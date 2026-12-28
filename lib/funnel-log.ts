// Durable, stage-by-stage receipt funnel telemetry for the Discovery Index.
//
// Storage (same Neon Postgres as capability_records and gate_offers;
// in-memory fallback when DATABASE_URL is unset):
//   funnel_events              sanitised POST/mutating attempts, newest first, capped
//   funnel_agg                 daily drop-off counters (day + field)
//
// Discovery GETs are aggregated only so crawler traffic cannot fill the event
// list. Receipt lifecycle POSTs and POST /mcp are stored as their own events.
//
// Never stores secrets, API keys, private keys, signatures, raw signed receipt
// bodies/tokens, or sensitive PII. Logging is fail-safe: record() never throws
// and a storage error never rejects a receipt request.

import { neon } from "@neondatabase/serverless";

export const EVENT_CAP = 5000;
export const MEMORY_CAP = 1000;
export const EXPIRY_DAYS = 400;
export const STORE_TIMEOUT_MS = 3000;
export const UA_MAX = 180;
export const RECEIPT_ID_CAP = 50;

export const STAGES = [
  "discovery",
  "offer",
  "accept",
  "verify",
  "mcp",
  "records",
] as const;

export type FunnelStage = (typeof STAGES)[number];

export type FunnelEvent = {
  at: string;
  stage: FunnelStage;
  endpoint: string;
  method: string;
  status: number;
  channel: "rest" | "mcp";
  user_agent: string;
  ip: string;
  target_id: string | null;
  offer_id: string | null;
  receipt_id: string | null;
  receipt_ids?: string[];
  target_ids?: Array<string | null>;
  query_id: string | null;
  error_code: string | null;
  outcome: string;
  rpc_method?: string;
  tool?: string;
  client_name?: string;
  client_version?: string;
};

export type FunnelSummary = {
  days: number;
  from: string;
  to: string;
  attempts: number;
  byStage: Record<string, number>;
  byStatus: Record<string, number>;
  byOutcome: Record<string, number>;
  byError: Record<string, number>;
  byUserAgent: Record<string, number>;
  byChannel: Record<string, number>;
  discovery: Record<string, number>;
};

type HeaderSource = {
  headers?: Headers | Record<string, string | string[] | undefined> | { get?: (name: string) => string | null };
  url?: string;
  method?: string;
};

type Store = {
  ensure(): Promise<void>;
  insertEvent(event: FunnelEvent): Promise<void>;
  incrAgg(day: string, field: string, n: number): Promise<void>;
  listEvents(limit: number): Promise<FunnelEvent[]>;
  readAgg(day: string): Promise<Record<string, number>>;
};

type FunnelMemory = {
  events: FunnelEvent[];
  agg: Map<string, Record<string, number>>;
};

function memoryState(): FunnelMemory {
  const g = globalThis as typeof globalThis & { __ldediFunnelMemory?: FunnelMemory };
  if (!g.__ldediFunnelMemory) {
    g.__ldediFunnelMemory = { events: [], agg: new Map() };
  }
  return g.__ldediFunnelMemory;
}

const pending: Promise<unknown>[] = [];

let schemaReady = false;
let storeOverride: Store | null = null;
let forceMemory = false;

function utcDay(value?: string | Date): string {
  const d = value ? new Date(value) : new Date();
  if (!Number.isFinite(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function clip(value: unknown, n: number): string {
  const s = String(value == null ? "" : value).replace(/[\r\n\t]+/g, " ").trim();
  if (!s) return "";
  return s.length > n ? s.slice(0, n) : s;
}

function header(req: HeaderSource | null | undefined, name: string): string {
  const h = req && req.headers;
  if (!h) return "";
  if (typeof (h as Headers).get === "function") {
    return String((h as Headers).get(name) || "");
  }
  const lower = name.toLowerCase();
  for (const k of Object.keys(h as Record<string, unknown>)) {
    if (k.toLowerCase() === lower) {
      const v = (h as Record<string, string | string[] | undefined>)[k];
      if (v == null) return "";
      return Array.isArray(v) ? String(v[0] || "") : String(v);
    }
  }
  return "";
}

export function clientIp(req: HeaderSource | null | undefined): string {
  const fwd = header(req, "x-forwarded-for");
  if (fwd) return clip(fwd.split(",")[0], 64) || "unknown";
  const real = header(req, "x-real-ip");
  if (real) return clip(real, 64) || "unknown";
  return "unknown";
}

export function userAgent(req: HeaderSource | null | undefined): string {
  return clip(header(req, "user-agent"), UA_MAX);
}

export function endpointOf(req: HeaderSource | null | undefined, fallback = ""): string {
  const raw = (req && req.url) || fallback || "";
  try {
    const path = raw.startsWith("http") ? new URL(raw).pathname : String(raw).split("?")[0];
    if (path === "/api/mcp" || path.startsWith("/api/mcp/")) return "/mcp";
    return clip(path, 160) || fallback || "";
  } catch {
    return fallback || "";
  }
}

export function channelOf(req: HeaderSource | null | undefined): "rest" | "mcp" {
  const tagged = header(req, "x-ldedi-funnel-channel").toLowerCase();
  if (tagged === "mcp") return "mcp";
  const path = endpointOf(req, "");
  if (path === "/mcp" || path.startsWith("/mcp/")) return "mcp";
  return "rest";
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const OFFER_ID = /^rec-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIPT_ID = /^qr-\d{8}-[0-9a-f]{8}$/i;
const QUERY_ID = /^q-\d{8}-[0-9a-f]{8}$/i;

export function safeId(value: unknown, kind?: "offer" | "receipt" | "query" | "any"): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s || s.length > 80) return null;
  if (kind === "offer") return OFFER_ID.test(s) ? s : SAFE_ID.test(s) && s.startsWith("rec-") ? s : null;
  if (kind === "receipt") return RECEIPT_ID.test(s) ? s : null;
  if (kind === "query") return QUERY_ID.test(s) ? s : null;
  return SAFE_ID.test(s) ? s : null;
}

function looksSecret(value: string): boolean {
  const s = value.toLowerCase();
  if (s.includes("-----begin")) return true;
  if (s.includes("private")) return true;
  if (/^[0-9a-f]{128,}$/i.test(value)) return true;
  return false;
}

function safeTarget(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = clip(value, 80);
  if (!s || looksSecret(s)) return null;
  if (s.includes("@") && s.includes(".")) return null;
  return s;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function errorCodeOf(body: unknown): string | null {
  const obj = asObject(body);
  if (!obj) return null;
  if (typeof obj.error === "string") return clip(obj.error, 80) || null;
  const err = asObject(obj.error);
  if (err) {
    if (err.code != null) return clip("jsonrpc_" + String(err.code), 80);
    if (typeof err.message === "string") return clip(err.message, 80) || null;
  }
  return null;
}

type ReceiptPair = { receipt_id: string; target_id: string | null };

function receiptIdOf(value: unknown): string | null {
  const direct = safeId(value, "receipt") || safeId(value, "any");
  if (direct && RECEIPT_ID.test(direct)) return direct;
  return safeId(value, "receipt");
}

function targetOfRecord(rec: Record<string, unknown> | null, receipt: Record<string, unknown> | null): string | null {
  return (
    safeTarget(receipt && receipt.record_id) ||
    safeTarget(rec && rec.record_id) ||
    safeTarget(rec && rec.display_name) ||
    null
  );
}

function pushPair(pairs: ReceiptPair[], receipt_id: string | null, target_id: string | null) {
  if (!receipt_id) return;
  const existing = pairs.find((p) => p.receipt_id === receipt_id);
  if (existing) {
    if (!existing.target_id && target_id) existing.target_id = target_id;
    return;
  }
  if (pairs.length >= RECEIPT_ID_CAP) return;
  pairs.push({ receipt_id, target_id });
}

function collectReceiptPairs(body: Record<string, unknown> | null): ReceiptPair[] {
  const pairs: ReceiptPair[] = [];
  if (!body) return pairs;
  const records = body.records;
  if (Array.isArray(records)) {
    for (const row of records) {
      const rec = asObject(row);
      const receipt = rec ? asObject(rec.receipt) : null;
      const id = receipt ? receiptIdOf(receipt.receipt_id) : rec ? receiptIdOf(rec.receipt_id) : null;
      pushPair(pairs, id, targetOfRecord(rec, receipt));
    }
  }
  const envelope = asObject(body.envelope);
  if (envelope && Array.isArray(envelope.receipt_ids)) {
    for (const id of envelope.receipt_ids) {
      pushPair(pairs, receiptIdOf(id), null);
    }
  }
  if (Array.isArray(body.receipt_ids)) {
    for (const id of body.receipt_ids) {
      pushPair(pairs, receiptIdOf(id), null);
    }
  }
  pushPair(pairs, receiptIdOf(body.receipt_id), safeTarget(body.record_id));
  const nestedReceipt = asObject(body.receipt);
  if (nestedReceipt) {
    pushPair(pairs, receiptIdOf(nestedReceipt.receipt_id), safeTarget(nestedReceipt.record_id) || safeTarget(body.record_id));
  }
  return pairs;
}

function firstReceiptId(body: Record<string, unknown> | null): string | null {
  const pairs = collectReceiptPairs(body);
  return pairs[0] ? pairs[0].receipt_id : null;
}

function mergeReceiptPairs(primary: ReceiptPair[], extra: ReceiptPair[]): ReceiptPair[] {
  const pairs = primary.slice();
  for (const pair of extra) pushPair(pairs, pair.receipt_id, pair.target_id);
  return pairs;
}

function safeReceiptIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const id = receiptIdOf(item);
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= RECEIPT_ID_CAP) break;
  }
  return out;
}

function safeTargetIds(value: unknown, n: number): Array<string | null> {
  if (!Array.isArray(value)) return [];
  const out: Array<string | null> = [];
  for (let i = 0; i < Math.min(value.length, n, RECEIPT_ID_CAP); i++) {
    out.push(safeTarget(value[i]));
  }
  return out;
}

function targetFrom(reqBody: Record<string, unknown> | null, resBody: Record<string, unknown> | null): string | null {
  const candidates = [
    reqBody && reqBody.record_id,
    reqBody && reqBody.firm,
    reqBody && reqBody.counsel,
    resBody && resBody.record_id,
    resBody && resBody.key_id,
  ];
  const query = reqBody ? asObject(reqBody.query) : null;
  if (query) candidates.push(query.firm, query.record_id);
  const resQuery = resBody ? asObject(resBody.query) : null;
  if (resQuery) candidates.push(resQuery.firm);
  for (const c of candidates) {
    const t = safeTarget(c);
    if (t) return t;
  }
  return null;
}

export function outcomeFor(stage: FunnelStage, status: number, body: unknown): string {
  const obj = asObject(body);
  const err = errorCodeOf(body);
  if (status === 405 || err === "method_not_allowed") return "method_not_allowed";
  if (status >= 500) return "server_error";
  if (stage === "offer") {
    if (status < 400 && obj && obj.offer_id) return "offer_created";
    if (status >= 400) return "validation_error";
    return "other";
  }
  if (stage === "accept") {
    if (status < 400 && obj && (obj.accepted === true || obj.receipts === true)) return "receipt_accepted";
    if (status >= 400) return "validation_error";
    return "other";
  }
  if (stage === "verify") {
    if (obj && obj.ok === true && obj.live === true) return "receipt_verified";
    if (obj && obj.ok === true && (obj.expired === true || obj.live === false)) return "receipt_expired";
    if (obj && obj.ok === false) return "receipt_invalid";
    if (status >= 400) return "validation_error";
    return "receipt_invalid";
  }
  if (stage === "mcp") {
    if (status >= 400 || err || (obj && obj.error)) return "rejected";
    const result = obj ? asObject(obj.result) : null;
    if (result && result.isError === true) return "rejected";
    return "ok";
  }
  if (status >= 400 || err) return "validation_error";
  return "ok";
}

export function sanitizeEvent(input: Partial<FunnelEvent> & Record<string, unknown>): FunnelEvent {
  const stage = STAGES.includes(input.stage as FunnelStage) ? (input.stage as FunnelStage) : "offer";
  const event: FunnelEvent = {
    at: typeof input.at === "string" && input.at ? input.at : new Date().toISOString(),
    stage,
    endpoint: clip(input.endpoint, 160),
    method: clip(String(input.method || "POST").toUpperCase(), 8),
    status: Number.isFinite(Number(input.status)) ? Number(input.status) : 0,
    channel: input.channel === "mcp" ? "mcp" : "rest",
    user_agent: clip(input.user_agent, UA_MAX),
    ip: clip(input.ip, 64) || "unknown",
    target_id: safeTarget(input.target_id),
    offer_id: safeId(input.offer_id, "offer") || safeId(input.offer_id, "any"),
    receipt_id: safeId(input.receipt_id, "receipt"),
    query_id: safeId(input.query_id, "query"),
    error_code: input.error_code ? clip(input.error_code, 80) : null,
    outcome: clip(input.outcome, 40) || "other",
  };
  if (event.offer_id && looksSecret(event.offer_id)) event.offer_id = null;
  const receipt_ids = safeReceiptIds(input.receipt_ids);
  const target_ids = safeTargetIds(input.target_ids, Math.max(receipt_ids.length, Array.isArray(input.target_ids) ? input.target_ids.length : 0) || RECEIPT_ID_CAP);
  if (event.receipt_id && !receipt_ids.includes(event.receipt_id)) {
    receipt_ids.unshift(event.receipt_id);
    target_ids.unshift(event.target_id);
  }
  if (!event.receipt_id && receipt_ids[0]) event.receipt_id = receipt_ids[0];
  if (receipt_ids.length) event.receipt_ids = receipt_ids;
  const alignedTargets = target_ids.slice(0, receipt_ids.length || target_ids.length);
  if (alignedTargets.some((t) => t)) event.target_ids = alignedTargets;
  if (!event.target_id) {
    const firstTarget = target_ids.find((t) => t);
    if (firstTarget) event.target_id = firstTarget;
  }
  if (typeof input.rpc_method === "string" && input.rpc_method) event.rpc_method = clip(input.rpc_method, 80);
  if (typeof input.tool === "string" && input.tool) event.tool = clip(input.tool, 40);
  if (typeof input.client_name === "string" && input.client_name) event.client_name = clip(input.client_name, 80);
  if (typeof input.client_version === "string" && input.client_version) event.client_version = clip(input.client_version, 40);
  return event;
}

export function publicEvent(event: FunnelEvent | null, includeIp: boolean): FunnelEvent | null {
  if (!event) return null;
  const out = { ...event };
  if (!includeIp) delete (out as { ip?: string }).ip;
  return out;
}

function useMemory(): boolean {
  return forceMemory || !process.env.DATABASE_URL;
}

function sql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

const postgresStore: Store = {
  async ensure() {
    if (schemaReady) return;
    const db = sql();
    await db`
      CREATE TABLE IF NOT EXISTS funnel_events (
        id BIGSERIAL PRIMARY KEY,
        at TIMESTAMPTZ NOT NULL DEFAULT now(),
        payload JSONB NOT NULL
      )
    `;
    await db`
      CREATE TABLE IF NOT EXISTS funnel_agg (
        day DATE NOT NULL,
        field TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, field)
      )
    `;
    schemaReady = true;
  },
  async insertEvent(event) {
    const db = sql();
    await db`INSERT INTO funnel_events (at, payload) VALUES (${event.at}::timestamptz, ${JSON.stringify(event)}::jsonb)`;
    await db`
      DELETE FROM funnel_events
      WHERE id <= COALESCE((SELECT MAX(id) FROM funnel_events), 0) - ${EVENT_CAP}
    `;
    await db`DELETE FROM funnel_events WHERE at < now() - interval '400 days'`;
  },
  async incrAgg(day, field, n) {
    const db = sql();
    await db`
      INSERT INTO funnel_agg (day, field, count)
      VALUES (${day}::date, ${field}, ${n})
      ON CONFLICT (day, field) DO UPDATE SET count = funnel_agg.count + EXCLUDED.count
    `;
    await db`DELETE FROM funnel_agg WHERE day < CURRENT_DATE - 400`;
  },
  async listEvents(limit) {
    const db = sql();
    const rows = await db`
      SELECT payload FROM funnel_events
      ORDER BY id DESC
      LIMIT ${limit}
    `;
    return (rows as Array<{ payload: FunnelEvent | string }>).map((r) => {
      const p = r.payload;
      return typeof p === "string" ? (JSON.parse(p) as FunnelEvent) : p;
    }).filter(Boolean);
  },
  async readAgg(day) {
    const db = sql();
    const rows = await db`SELECT field, count FROM funnel_agg WHERE day = ${day}::date`;
    const out: Record<string, number> = {};
    for (const row of rows as Array<{ field: string; count: number }>) {
      out[String(row.field)] = Number(row.count) || 0;
    }
    return out;
  },
};

const memoryStore: Store = {
  async ensure() {},
  async insertEvent(event) {
    const mem = memoryState();
    mem.events.unshift(event);
    if (mem.events.length > MEMORY_CAP) mem.events.pop();
  },
  async incrAgg(day, field, n) {
    const mem = memoryState();
    const h = mem.agg.get(day) || {};
    h[field] = (h[field] || 0) + n;
    mem.agg.set(day, h);
  },
  async listEvents(limit) {
    return memoryState().events.slice(0, limit);
  },
  async readAgg(day) {
    return memoryState().agg.get(day) || {};
  },
};

function currentStore(): Store {
  if (storeOverride) return storeOverride;
  return useMemory() ? memoryStore : postgresStore;
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("funnel log timeout")), STORE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function keepAlive(promise: Promise<unknown>) {
  try {
    const ctx = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as
      | { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }
      | undefined;
    const c = ctx && typeof ctx.get === "function" ? ctx.get() : null;
    if (c && typeof c.waitUntil === "function") c.waitUntil(promise);
  } catch {
    /* never matters */
  }
}

function track(promise: Promise<unknown>) {
  pending.push(promise);
  promise.finally(() => {
    const i = pending.indexOf(promise);
    if (i >= 0) pending.splice(i, 1);
  });
}

function aggFields(event: FunnelEvent): string[] {
  const fields = [
    `n|${event.stage}`,
    `st|${event.stage}|${event.status}`,
    `out|${event.stage}|${event.outcome}`,
    `ua|${clip(event.user_agent || "(none)", 80)}`,
    `ch|${event.channel}`,
  ];
  if (event.error_code) fields.push(`err|${event.error_code}`);
  if (event.stage === "discovery") fields.push(`disc|${event.endpoint}`);
  return fields;
}

function emitConsole(event: FunnelEvent) {
  try {
    console.log(JSON.stringify({ type: "funnel", ...event }));
  } catch {
    /* ignore */
  }
}

async function persist(event: FunnelEvent, storeEvent: boolean) {
  const store = currentStore();
  await store.ensure();
  const day = utcDay(event.at);
  const jobs = aggFields(event).map((field) => store.incrAgg(day, field, 1));
  if (storeEvent) jobs.push(store.insertEvent(event));
  await Promise.all(jobs);
}

/** Fire-and-forget. Always resolves. Never throws. */
export function record(partial: Partial<FunnelEvent> & Record<string, unknown>, opts?: { storeEvent?: boolean }): Promise<boolean> {
  try {
    const event = sanitizeEvent(partial);
    emitConsole(event);
    const storeEvent = opts?.storeEvent !== false && event.stage !== "discovery";
    const done = withTimeout(persist(event, storeEvent)).then(
      () => true,
      (err) => {
        try {
          console.error("funnel log failed:", err instanceof Error ? err.message : err);
        } catch {
          /* ignore */
        }
        return false;
      }
    );
    track(done);
    keepAlive(done);
    return done;
  } catch {
    return Promise.resolve(false);
  }
}

export function recordDiscovery(req: HeaderSource, endpoint?: string, status = 200): Promise<boolean> {
  try {
    return record(
      {
        stage: "discovery",
        endpoint: endpoint || endpointOf(req, ""),
        method: String((req && req.method) || "GET").toUpperCase(),
        status,
        channel: channelOf(req),
        user_agent: userAgent(req),
        ip: clientIp(req),
        outcome: status >= 400 ? "validation_error" : "ok",
      },
      { storeEvent: false }
    );
  } catch {
    return Promise.resolve(false);
  }
}

function parseMaybeJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readRequestJson(req: { clone?: () => { json: () => Promise<unknown>; text?: () => Promise<string> }; json?: () => Promise<unknown> }): Promise<unknown> {
  try {
    if (typeof req.clone === "function") {
      const cloned = req.clone();
      try {
        return await cloned.json();
      } catch {
        if (typeof cloned.text === "function") return parseMaybeJson(await cloned.text());
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function readResponseJson(res: Response): Promise<unknown> {
  try {
    const cloned = res.clone();
    const text = await cloned.text();
    return parseMaybeJson(text);
  } catch {
    return null;
  }
}

export function fieldsFrom(
  req: HeaderSource,
  stage: FunnelStage,
  status: number,
  reqBody: unknown,
  resBody: unknown,
  endpoint?: string
): FunnelEvent {
  const request = asObject(reqBody);
  const response = asObject(resBody);
  const mcpResult = response ? asObject(response.result) : null;
  let nested: Record<string, unknown> | null = response;
  if (stage === "mcp" && mcpResult && Array.isArray(mcpResult.content)) {
    const first = asObject(mcpResult.content[0]);
    if (first && typeof first.text === "string") nested = asObject(parseMaybeJson(first.text)) || nested;
  }
  const offer_id =
    safeId(request && request.offer_id, "offer") ||
    safeId(nested && nested.offer_id, "offer") ||
    safeId(request && request.accept_id, "offer") ||
    safeId(nested && nested.accept_id, "offer");
  const pairs = mergeReceiptPairs(collectReceiptPairs(nested), collectReceiptPairs(request));
  const receiptFromBody = request ? asObject(request.receipt) : null;
  if (receiptFromBody) {
    pushPair(pairs, receiptIdOf(receiptFromBody.receipt_id), safeTarget(receiptFromBody.record_id) || safeTarget(request && request.record_id));
  }
  const receipt_id =
    (pairs[0] && pairs[0].receipt_id) ||
    firstReceiptId(nested) ||
    firstReceiptId(request) ||
    safeId(request && asObject(request.receipt)?.receipt_id, "receipt");
  const query_id =
    safeId(nested && nested.query_id, "query") ||
    safeId(request && request.query_id, "query") ||
    safeId(nested && asObject(nested.envelope)?.query_id, "query");
  const err = errorCodeOf(nested) || errorCodeOf(response);
  const rpc_method = request && typeof request.method === "string" ? request.method : undefined;
  const params = request ? asObject(request.params) : null;
  const tool = params && typeof params.name === "string" ? params.name : undefined;
  const meta = params ? asObject(params._meta) : null;
  const clientInfo =
    (params && asObject(params.clientInfo)) ||
    (meta && asObject(meta["io.modelcontextprotocol/clientInfo"])) ||
    null;
  const client_name = clientInfo && typeof clientInfo.name === "string" ? clip(clientInfo.name, 80) : undefined;
  const client_version = clientInfo && typeof clientInfo.version === "string" ? clip(clientInfo.version, 40) : undefined;
  const receipt_ids = pairs.map((p) => p.receipt_id);
  const target_ids = pairs.map((p) => p.target_id);
  return sanitizeEvent({
    stage,
    endpoint: endpoint || endpointOf(req, ""),
    method: String((req && req.method) || "POST").toUpperCase(),
    status,
    channel: channelOf(req),
    user_agent: userAgent(req),
    ip: clientIp(req),
    target_id: targetFrom(request, nested) || (target_ids.find((t) => t) ?? null),
    offer_id,
    receipt_id,
    receipt_ids,
    target_ids,
    query_id,
    error_code: err,
    outcome: outcomeFor(stage, status, nested || response),
    rpc_method,
    tool,
    client_name,
    client_version,
  });
}

export async function observeJsonRoute(
  req: HeaderSource & { clone?: () => { json: () => Promise<unknown> } },
  stage: FunnelStage,
  handler: () => Promise<Response>,
  endpoint?: string
): Promise<Response> {
  const reqBody = await readRequestJson(req);
  let res: Response;
  try {
    res = await handler();
  } catch (err) {
    try {
      record(
        fieldsFrom(req, stage, 500, reqBody, { error: err instanceof Error ? err.message : "error" }, endpoint)
      );
    } catch {
      /* fail-safe */
    }
    throw err;
  }
  try {
    const resBody = await readResponseJson(res);
    record(fieldsFrom(req, stage, res.status, reqBody, resBody, endpoint));
  } catch {
    /* fail-safe */
  }
  return res;
}

export async function observeDiscovery(
  req: HeaderSource,
  endpoint: string,
  handler: () => Promise<Response>
): Promise<Response> {
  try {
    const res = await handler();
    try {
      recordDiscovery(req, endpoint, res.status);
    } catch {
      /* fail-safe */
    }
    return res;
  } catch (err) {
    try {
      recordDiscovery(req, endpoint, 500);
    } catch {
      /* fail-safe */
    }
    throw err;
  }
}

export function methodNotAllowed(req: HeaderSource, stage: FunnelStage, endpoint: string): Response {
  const body = { error: "method_not_allowed" };
  try {
    record({
      stage,
      endpoint,
      method: String((req && req.method) || "GET").toUpperCase(),
      status: 405,
      channel: channelOf(req),
      user_agent: userAgent(req),
      ip: clientIp(req),
      error_code: "method_not_allowed",
      outcome: "method_not_allowed",
    });
  } catch {
    /* fail-safe */
  }
  return Response.json(body, { status: 405, headers: { Allow: "POST" } });
}

function addCount(map: Record<string, number>, key: string, n: number) {
  if (!key) return;
  map[key] = (map[key] || 0) + n;
}

function emptySummary(): Omit<FunnelSummary, "days" | "from" | "to"> {
  return {
    attempts: 0,
    byStage: {},
    byStatus: {},
    byOutcome: {},
    byError: {},
    byUserAgent: {},
    byChannel: {},
    discovery: {},
  };
}

function mergeAgg(summary: ReturnType<typeof emptySummary>, hash: Record<string, number>) {
  for (const [field, raw] of Object.entries(hash || {})) {
    const n = Number(raw) || 0;
    if (!n) continue;
    const parts = String(field).split("|");
    const kind = parts[0];
    if (kind === "disc") {
      addCount(summary.discovery, parts[1] || "", n);
    } else if (kind === "n") {
      summary.attempts += n;
      addCount(summary.byStage, parts[1], n);
    } else if (kind === "st") {
      addCount(summary.byStatus, parts[1] + ":" + parts[2], n);
    } else if (kind === "out") {
      addCount(summary.byOutcome, parts[1] + ":" + parts[2], n);
    } else if (kind === "err") {
      addCount(summary.byError, parts[1], n);
    } else if (kind === "ua") {
      addCount(summary.byUserAgent, parts[1], n);
    } else if (kind === "ch") {
      addCount(summary.byChannel, parts[1], n);
    }
  }
}

export async function summarise(opts?: { days?: number; now?: string | Date }): Promise<FunnelSummary> {
  const n = Math.min(Math.max(1, Math.floor(Number(opts?.days) || 14)), 90);
  const when = opts?.now ? new Date(opts.now) : new Date();
  const dates: string[] = [];
  for (let i = n - 1; i >= 0; i--) dates.push(utcDay(new Date(when.getTime() - i * 86400000)));
  const store = currentStore();
  try {
    await withTimeout(store.ensure());
  } catch {
    /* inspect still returns empty rather than throwing to callers that catch */
  }
  const hashes = await Promise.all(
    dates.map(async (d) => {
      try {
        return await withTimeout(store.readAgg(d));
      } catch {
        return {};
      }
    })
  );
  const summary = emptySummary() as FunnelSummary;
  summary.days = n;
  summary.from = dates[0];
  summary.to = dates[dates.length - 1];
  for (const h of hashes) mergeAgg(summary, h);
  return summary;
}

export async function inspect(opts?: { days?: number; limit?: number; admin?: boolean; now?: string | Date }) {
  const summary = await summarise({ days: opts?.days, now: opts?.now });
  const limit = Math.min(Math.max(1, Math.floor(Number(opts?.limit) || 100)), 500);
  let events: FunnelEvent[] = [];
  try {
    const store = currentStore();
    await withTimeout(store.ensure());
    events = await withTimeout(store.listEvents(limit));
  } catch {
    events = [];
  }
  return {
    summary,
    events: events.map((e) => publicEvent(e, !!opts?.admin)).filter(Boolean),
  };
}

export async function flush(): Promise<void> {
  await Promise.all(pending.slice());
}

export function _reset() {
  const mem = memoryState();
  mem.events.length = 0;
  mem.agg.clear();
  schemaReady = false;
  pending.length = 0;
}

export function _memoryEvents() {
  return memoryState().events;
}

export function _memoryAgg() {
  return memoryState().agg;
}

export function _setStore(store: Store | null) {
  storeOverride = store;
}

export function _forceMemory(on: boolean) {
  forceMemory = on;
}

export { utcDay };
