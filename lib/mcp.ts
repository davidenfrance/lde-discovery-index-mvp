import { NextRequest, NextResponse } from "next/server";
import { GET as identityGet } from "@/app/api/v1/index-identity/route";
import { GET as termsGet } from "@/app/api/v1/terms/route";
import { GET as recordsGet } from "@/app/api/v1/records/route";
import { POST as offerPost } from "@/app/api/v1/receipt/offer/route";
import { POST as acceptPost } from "@/app/api/v1/receipt/accept-mvp/route";
import { POST as verifyPost } from "@/app/api/v1/receipts/verify/route";

export const MCP_PROTOCOL = "2025-06-18";
export const MCP_PROTOCOL_MODERN = "2026-07-28";
export const MCP_SUPPORTED_VERSIONS = [MCP_PROTOCOL_MODERN, MCP_PROTOCOL] as const;

const SERVER_INFO = { name: "lde-discovery-index", version: "1.0.0" };
const DISCOVER_TTL_MS = 3600000;
const LIST_TTL_MS = 300000;

const INSTRUCTIONS =
  "London Digital Escrow Discovery Index. Read and receipt tools only. " +
  "The caller signs the receipt acceptance locally with its identity-device private key. " +
  "Never send a private key, seed, or PEM. " +
  "index_identity returns the signed index statement. " +
  "index_terms returns terms_id and terms_hash. " +
  "list_records returns the thin list, or the fat list when interrogator_key_id is supplied. " +
  "receipt_offer then accept_receipt issues the signed QueryReceipt. " +
  "verify_receipt checks a receipt. This server does not publish, revoke, or open an enquiry. " +
  "Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future. " +
  "English Common Law. Adults in a trade or profession only.";

const FORBIDDEN = ["private_key", "private_key_pem", "seed", "seed_phrase", "secret", "pem"];

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
};

const TOOLS: ToolDef[] = [
  {
    name: "index_identity",
    description: "Returns the signed Discovery Index identity statement and index public key hint. Read-only.",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "index_terms",
    description: "Returns the current LDEDI terms id and terms_hash required before a receipt offer. Read-only.",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_records",
    description:
      "Lists capability records. Without interrogator_key_id this is the thin public list. With a 64-character hex identity-device public key it is the fat list. Pass accept_id only after accept_receipt if a receipt-graded list is required. Read-only. Does not publish.",
    readOnly: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        interrogator_key_id: { type: "string", description: "64 lowercase hex Ed25519 public key. Optional." },
        task: { type: "string" },
        jurisdiction: { type: "string" },
        firm: { type: "string" },
        currency: { type: "string" },
        max_usd: { type: "number" },
        accept_id: { type: "string", description: "Accepted offer id, only when a receipt-graded list is required." },
      },
    },
  },
  {
    name: "receipt_offer",
    description:
      "Asks the Index for a receipt offer under FS-RECEIPT-1.0. Requires the identity-device public key and the current terms_hash from index_terms. Does not accept the offer.",
    readOnly: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["interrogator_key_id", "terms_hash"],
      properties: {
        interrogator_key_id: { type: "string" },
        terms_hash: { type: "string" },
        task: { type: "string" },
        jurisdiction: { type: "string" },
        firm: { type: "string" },
        verification: { type: "string" },
        language: { type: "string" },
      },
    },
  },
  {
    name: "accept_receipt",
    description:
      "Forwards a locally signed acceptance of a receipt offer. signature is the hex Ed25519 signature over the accept statement. The private key must not be sent.",
    readOnly: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["offer_id", "interrogator_key_id", "signature"],
      properties: {
        offer_id: { type: "string" },
        interrogator_key_id: { type: "string" },
        signature: { type: "string" },
      },
    },
  },
  {
    name: "verify_receipt",
    description: "Checks an index-signed QueryReceipt. Returns ok and live. Read-only.",
    readOnly: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["receipt"],
      properties: {
        receipt: { type: "object", description: "The QueryReceipt object exactly as issued." },
      },
    },
  },
];

export const MCP_ALLOW = "GET, POST, DELETE, OPTIONS";

const MCP_CORS_HEADERS: Record<string, string> = {
  Allow: MCP_ALLOW,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": MCP_ALLOW,
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "7200",
};

function originOf(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "www.londonagenticnetwork.com";
  const proto = req.headers.get("x-forwarded-proto") || "https";
  return `${proto}://${host}`;
}

export function mcpCorsHeaders(): Record<string, string> {
  return { ...MCP_CORS_HEADERS };
}

function withMcpCors(res: NextResponse): NextResponse {
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    res.headers.set(name, value);
  }
  return res;
}

function emptyMcp(status: number): NextResponse {
  return withMcpCors(new NextResponse(null, { status }));
}

function secretsPresent(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.keys(value as Record<string, unknown>).some((k) => FORBIDDEN.includes(k));
}

async function readResult(res: Response): Promise<{ status: number; body: unknown }> {
  const text = await res.text();
  if (!text) return { status: res.status, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: { text } };
  }
}

function jsonRequest(url: string, method: string, body?: unknown, headers?: Record<string, string>): NextRequest {
  const init: { method: string; headers: Record<string, string>; body?: string } = {
    method,
    headers: { "content-type": "application/json", ...(headers || {}) },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return new NextRequest(url, init);
}

function clientHeaders(req: NextRequest): Record<string, string> {
  const out: Record<string, string> = { "x-ldedi-funnel-channel": "mcp" };
  const ua = req.headers.get("user-agent");
  if (ua) out["user-agent"] = ua;
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) out["x-forwarded-for"] = fwd;
  const real = req.headers.get("x-real-ip");
  if (real) out["x-real-ip"] = real;
  return out;
}

export async function callTool(name: string, args: Record<string, unknown>, origin: string, inbound?: Record<string, string>) {
  const hop = inbound || { "x-ldedi-funnel-channel": "mcp" };
  if (secretsPresent(args)) {
    return { isError: true, status: 400, body: { error: "private_key_refused", message: "Do not send a private key, seed, or PEM." } };
  }
  if (name === "index_identity") {
    return { isError: false, ...(await readResult(await identityGet(jsonRequest(origin + "/api/v1/index-identity", "GET", undefined, hop)))) };
  }
  if (name === "index_terms") {
    return { isError: false, ...(await readResult(await termsGet(jsonRequest(origin + "/api/v1/terms", "GET", undefined, hop)))) };
  }
  if (name === "list_records") {
    const params = new URLSearchParams();
    for (const key of ["task", "jurisdiction", "firm", "currency"] as const) {
      if (typeof args[key] === "string" && args[key]) params.set(key, String(args[key]));
    }
    if (typeof args.max_usd === "number") params.set("max_usd", String(args.max_usd));
    const headers: Record<string, string> = { ...hop };
    if (args.interrogator_key_id) headers["x-ldedi-interrogator-key"] = String(args.interrogator_key_id);
    if (args.accept_id && args.interrogator_key_id) {
      params.set("receipt", "1");
      params.set("accept_id", String(args.accept_id));
    }
    const url = origin + "/api/v1/records" + (params.toString() ? "?" + params.toString() : "");
    return { isError: false, ...(await readResult(await recordsGet(jsonRequest(url, "GET", undefined, headers)))) };
  }
  if (name === "receipt_offer") {
    const body = {
      interrogator_key_id: args.interrogator_key_id,
      terms_hash: args.terms_hash,
      task: args.task,
      jurisdiction: args.jurisdiction,
      firm: args.firm,
      verification: args.verification,
      language: args.language,
    };
    return { isError: false, ...(await readResult(await offerPost(jsonRequest(origin + "/api/v1/receipt/offer", "POST", body, hop)))) };
  }
  if (name === "accept_receipt") {
    const body = {
      offer_id: args.offer_id,
      interrogator_key_id: args.interrogator_key_id,
      signature: args.signature,
    };
    return { isError: false, ...(await readResult(await acceptPost(jsonRequest(origin + "/api/v1/receipt/accept-mvp", "POST", body, hop)))) };
  }
  if (name === "verify_receipt") {
    return { isError: false, ...(await readResult(await verifyPost(jsonRequest(origin + "/api/v1/receipts/verify", "POST", args.receipt, hop)))) };
  }
  return { isError: true, status: 400, body: { error: "unknown_tool", message: `Unknown tool ${name}.` } };
}

function rpcError(id: unknown, code: number, message: string, data?: unknown) {
  const error: { code: number; message: string; data?: unknown } = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error };
}

function headerOf(req: NextRequest, name: string): string {
  return String(req.headers.get(name) || "").trim();
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function decodeHeaderValue(value: string): string {
  const raw = String(value || "");
  if (raw.startsWith("=?base64?") && raw.endsWith("?=")) {
    try {
      return Buffer.from(raw.slice(9, -2), "base64").toString("utf8");
    } catch {
      return raw;
    }
  }
  return raw;
}

function requestMeta(params: Record<string, unknown> | undefined): Record<string, unknown> | null {
  return asObject(params && params._meta);
}

function metaProtocolVersion(params: Record<string, unknown> | undefined): string {
  const meta = requestMeta(params);
  const value = meta && meta["io.modelcontextprotocol/protocolVersion"];
  return typeof value === "string" ? value.trim() : "";
}

function isModernRequest(req: NextRequest, method: string, params: Record<string, unknown> | undefined): boolean {
  if (method === "initialize" || method === "notifications/initialized" || method === "initialized") return false;
  const headerVersion = headerOf(req, "mcp-protocol-version");
  const metaVersion = metaProtocolVersion(params);
  if (headerVersion === MCP_PROTOCOL_MODERN || metaVersion === MCP_PROTOCOL_MODERN) return true;
  if (method === "server/discover" && (headerVersion || metaVersion || requestMeta(params))) return true;
  if (metaVersion && metaVersion !== MCP_PROTOCOL) return true;
  return false;
}

function listedTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false },
  }));
}

function modernResult(result: Record<string, unknown>) {
  return {
    resultType: "complete",
    ...result,
    _meta: {
      "io.modelcontextprotocol/serverInfo": SERVER_INFO,
    },
  };
}

function discoverResult() {
  return modernResult({
    supportedVersions: [...MCP_SUPPORTED_VERSIONS],
    capabilities: { tools: { listChanged: false } },
    instructions: INSTRUCTIONS,
    ttlMs: DISCOVER_TTL_MS,
    cacheScope: "public",
  });
}

function jsonRpc(body: unknown, status = 200) {
  return NextResponse.json(body, { status });
}

function validateModern(req: NextRequest, msg: { id?: unknown; method?: string; params?: Record<string, unknown> }): NextResponse | null {
  const params = msg.params || {};
  const headerVersion = headerOf(req, "mcp-protocol-version");
  const methodHeader = headerOf(req, "mcp-method");
  const meta = requestMeta(params);
  const metaVersion = metaProtocolVersion(params);
  const capabilities = meta && meta["io.modelcontextprotocol/clientCapabilities"];

  if (!headerVersion && msg.method !== "server/discover") {
    return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: MCP-Protocol-Version is required"), 400);
  }
  if (methodHeader && decodeHeaderValue(methodHeader) !== msg.method) {
    return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: Mcp-Method does not match the request body"), 400);
  }
  if (!methodHeader && msg.method !== "server/discover") {
    return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: Mcp-Method is required"), 400);
  }
  if (msg.method === "tools/call") {
    const nameHeader = headerOf(req, "mcp-name");
    const bodyName = typeof params.name === "string" ? params.name : "";
    if (!nameHeader) {
      return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: Mcp-Name is required for tools/call"), 400);
    }
    if (decodeHeaderValue(nameHeader) !== bodyName) {
      return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: Mcp-Name does not match the request body"), 400);
    }
  }
  if (msg.method !== "server/discover" && (!metaVersion || capabilities == null || typeof capabilities !== "object" || Array.isArray(capabilities))) {
    return jsonRpc(rpcError(msg.id, -32602, "Invalid params: missing required _meta protocol fields"), 400);
  }
  if (headerVersion && metaVersion && headerVersion !== metaVersion) {
    return jsonRpc(rpcError(msg.id, -32020, "Header mismatch: MCP-Protocol-Version does not match _meta"), 400);
  }
  const requested = metaVersion || headerVersion;
  if (msg.method !== "server/discover" && requested && requested !== MCP_PROTOCOL_MODERN) {
    return jsonRpc(
      rpcError(msg.id, -32022, "Unsupported protocol version", {
        supported: [...MCP_SUPPORTED_VERSIONS],
        requested,
      }),
      400
    );
  }
  return null;
}

export async function handleMcp(req: NextRequest): Promise<NextResponse> {
  if (req.method === "OPTIONS") {
    return emptyMcp(204);
  }
  if (req.method === "DELETE") {
    // Stateless teardown: accept with or without Mcp-Session-Id.
    return emptyMcp(204);
  }
  if (req.method === "GET") {
    return withMcpCors(
      NextResponse.json({
        name: "London Digital Escrow Discovery Index",
        protocol: MCP_PROTOCOL,
        supportedVersions: [...MCP_SUPPORTED_VERSIONS],
        endpoint: originOf(req) + "/mcp",
        transport: "streamable-http",
        instructions: INSTRUCTIONS,
      })
    );
  }
  if (req.method !== "POST") {
    return withMcpCors(NextResponse.json({ error: "method_not_allowed" }, { status: 405 }));
  }
  return withMcpCors(await handleMcpPost(req));
}

async function handleMcpPost(req: NextRequest): Promise<NextResponse> {
  let msg: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    msg = await req.json();
  } catch {
    return NextResponse.json(rpcError(null, -32700, "Parse error"), { status: 400 });
  }
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return NextResponse.json(rpcError(msg && msg.id, -32600, "Invalid Request"), { status: 400 });
  }
  const isNotification = msg.id === undefined;
  const origin = originOf(req);
  const params = msg.params || {};
  const modern = isModernRequest(req, msg.method, params);

  if (msg.method === "initialize") {
    const result = {
      protocolVersion: MCP_PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    };
    return NextResponse.json({ jsonrpc: "2.0", id: msg.id ?? null, result });
  }
  if (msg.method === "notifications/initialized" || msg.method === "initialized") {
    return new NextResponse(null, { status: 202 });
  }

  if (modern) {
    const invalid = validateModern(req, msg);
    if (invalid) return invalid;
  }

  if (msg.method === "server/discover") {
    return NextResponse.json({ jsonrpc: "2.0", id: msg.id ?? null, result: discoverResult() });
  }
  if (msg.method === "ping") {
    if (modern) return jsonRpc(rpcError(msg.id, -32601, "Method not found: ping"), 404);
    return NextResponse.json({ jsonrpc: "2.0", id: msg.id ?? null, result: {} });
  }
  if (msg.method === "tools/list") {
    const tools = listedTools();
    const result = modern
      ? modernResult({ tools, ttlMs: LIST_TTL_MS, cacheScope: "public" })
      : { tools };
    return NextResponse.json({
      jsonrpc: "2.0",
      id: msg.id ?? null,
      result,
    });
  }
  if (msg.method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
    const known = TOOLS.some((t) => t.name === name);
    if (!known) return NextResponse.json(rpcError(msg.id, -32602, `Unknown tool ${name}`));
    try {
      const out = await callTool(name, args, origin, clientHeaders(req));
      const isError = out.isError || out.status >= 400;
      const result = {
        content: [{ type: "text", text: JSON.stringify(out.body) }],
        isError,
      };
      return NextResponse.json({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: modern ? modernResult(result) : result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "tool_failed";
      const result = { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
      return NextResponse.json({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: modern ? modernResult(result) : result,
      });
    }
  }
  if (isNotification) return new NextResponse(null, { status: 202 });
  if (modern) return jsonRpc(rpcError(msg.id, -32601, `Method not found: ${msg.method}`), 404);
  return NextResponse.json(rpcError(msg.id, -32601, `Method not found: ${msg.method}`));
}
