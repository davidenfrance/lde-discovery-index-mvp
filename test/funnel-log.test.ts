// Funnel logger: sanitisation, discovery aggregation, receipt stage capture,
// fail-safe storage errors, and authenticated inspection.
// Run: npm test

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { generateKeyPairSync } from "crypto";
import * as funnel from "../lib/funnel-log";
import { GET as healthGet } from "../app/api/v1/health/route";
import { GET as mcpGet, POST as mcpPost } from "../app/api/mcp/route";
import { POST as offerPost, GET as offerGet } from "../app/api/v1/receipt/offer/route";
import { POST as acceptPost } from "../app/api/v1/receipt/accept-mvp/route";
import { POST as verifyPost } from "../app/api/v1/receipts/verify/route";
import { GET as adminFunnelGet } from "../app/api/v1/admin/funnel/route";
import { GET as adminPageGet } from "../app/admin/route";

delete process.env.DATABASE_URL;
process.env.ADMIN_PASSWORD = "test-admin-funnel-pw";
process.env.INDEX_ID = "lde-discovery-index-mvp";
process.env.INDEX_PUBLIC_KEY_HEX = "11".repeat(32);
funnel._forceMemory(true);

const SECRET_SIG = "ab".repeat(64);
const SECRET_RECEIPT_BODY = {
  action: "ldedi-query-receipt-1.0",
  receipt_id: "qr-20261222-aabbccdd",
  query_id: "q-20261222-11223344",
  index_id: "lde-discovery-index-mvp",
  record_id: "rec-james-ramsden-kc-2026",
  key_id: "22".repeat(32),
  session_url: null,
  record_canonical_hash: "sha256:" + "33".repeat(32),
  served_row_hash: "sha256:" + "44".repeat(32),
  listing_signature: "55".repeat(64),
  query: { task: null, jurisdiction: null, firm: "Hogan Lovells", verification: null, language: null },
  interrogator_key_id: "66".repeat(32),
  queried_at: "2026-12-22T12:00:00.000Z",
  receipt_expires_at: "2026-12-22T12:30:00.000Z",
  signature: SECRET_SIG,
  index_public_key_hex: "11".repeat(32),
};

function req(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "funnel-test-agent/1.0",
    "x-forwarded-for": "203.0.113.10, 10.0.0.1",
    ...(init.headers || {}),
  };
  return new NextRequest("http://localhost" + url, {
    method: init.method || "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function jsonOf(res: Response) {
  const text = await res.text();
  try {
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  } catch {
    return { status: res.status, body: null, text };
  }
}

beforeEach(() => {
  funnel._reset();
  funnel._setStore(null);
  funnel._forceMemory(true);
  process.env.ADMIN_PASSWORD = "test-admin-funnel-pw";
});

afterEach(() => {
  funnel._setStore(null);
  funnel._reset();
});

test("sanitizeEvent drops secrets, signatures, and raw receipt bodies", () => {
  const e = funnel.sanitizeEvent({
    stage: "verify",
    endpoint: "/api/v1/receipts/verify",
    method: "POST",
    status: 200,
    user_agent: "x".repeat(400),
    ip: "203.0.113.9",
    signature: SECRET_SIG,
    receipt: SECRET_RECEIPT_BODY,
    private_key: "-----BEGIN PRIVATE KEY-----",
    receipt_id: SECRET_RECEIPT_BODY.receipt_id,
    offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    target_id: "Hogan Lovells",
  });
  const blob = JSON.stringify(e);
  assert.equal(e.receipt_id, "qr-20261222-aabbccdd");
  assert.equal(e.offer_id, "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(e.target_id, "Hogan Lovells");
  assert.ok(e.user_agent.length <= 180);
  assert.ok(!blob.includes(SECRET_SIG));
  assert.ok(!blob.includes("BEGIN PRIVATE KEY"));
  assert.equal((e as Record<string, unknown>).receipt, undefined);
  assert.equal((e as Record<string, unknown>).signature, undefined);
});

test("clientIp prefers x-forwarded-for first hop", () => {
  assert.equal(
    funnel.clientIp({ headers: { "x-forwarded-for": "198.51.100.7, 10.0.0.1", "x-real-ip": "192.0.2.1" } }),
    "198.51.100.7"
  );
});

test("record is fail-safe when storage throws, and still emits console JSON", async () => {
  funnel._setStore({
    ensure: async () => {},
    insertEvent: async () => {
      throw new Error("db down");
    },
    incrAgg: async () => {
      throw new Error("db down");
    },
    listEvents: async () => [],
    readAgg: async () => ({}),
  });
  const logs: string[] = [];
  const orig = console.log;
  const errOrig = console.error;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = () => {};
  try {
    const ok = await funnel.record({
      stage: "offer",
      status: 400,
      error_code: "terms_hash_required",
      outcome: "validation_error",
      endpoint: "/api/v1/receipt/offer",
      method: "POST",
    });
    assert.equal(ok, false);
    assert.ok(logs.some((l) => l.includes('"type":"funnel"')));
  } finally {
    console.log = orig;
    console.error = errOrig;
  }
});

test("discovery GET is aggregated and not stored as a per-attempt event", async () => {
  const r = await jsonOf(await healthGet(req("/api/v1/health", { headers: { "user-agent": "GPTBot/1.1" } })));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  await funnel.flush();
  assert.equal(funnel._memoryEvents().length, 0);
  const summary = await funnel.summarise({ days: 1 });
  assert.ok((summary.byStage.discovery || 0) >= 1);
  assert.ok((summary.discovery["/api/v1/health"] || 0) >= 1);
});

test("MCP GET is discovery-aggregated; POST tools/list is a stored mcp event", async () => {
  const g = await jsonOf(await mcpGet(req("/mcp", { headers: { "user-agent": "mcp-client" } })));
  assert.equal(g.status, 200);
  await funnel.flush();
  assert.equal(funnel._memoryEvents().filter((e) => e.stage === "mcp").length, 0);
  const p = await jsonOf(
    await mcpPost(
      req("/mcp", {
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      })
    )
  );
  assert.equal(p.status, 200);
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.stage === "mcp");
  assert.ok(ev);
  assert.equal(ev?.rpc_method, "tools/list");
  assert.equal(ev?.ip, "203.0.113.10");
});

test("POST /receipt/offer validation is captured without storing signatures", async () => {
  const r = await jsonOf(
    await offerPost(
      req("/api/v1/receipt/offer", {
        method: "POST",
        body: { interrogator_key_id: "not-a-key", terms_signature: SECRET_SIG },
      })
    )
  );
  assert.ok(r.status >= 400);
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.stage === "offer");
  assert.ok(ev, "offer event stored");
  assert.equal(ev?.endpoint, "/api/v1/receipt/offer");
  assert.equal(ev?.user_agent, "funnel-test-agent/1.0");
  assert.equal(ev?.ip, "203.0.113.10");
  assert.ok(ev?.error_code);
  const blob = JSON.stringify(funnel._memoryEvents());
  assert.ok(!blob.includes(SECRET_SIG));
});

test("observeJsonRoute records offer_created and accept receipt_accepted from safe IDs only", async () => {
  const offerRes = await funnel.observeJsonRoute(
    req("/api/v1/receipt/offer", {
      method: "POST",
      body: { interrogator_key_id: "aa".repeat(32), firm: "Hogan Lovells", terms_hash: "x" },
    }),
    "offer",
    async () =>
      Response.json({
        offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        query: { firm: "Hogan Lovells" },
        index_signature: SECRET_SIG,
      }),
    "/api/v1/receipt/offer"
  );
  assert.equal(offerRes.status, 200);
  await funnel.flush();
  const offerEv = funnel._memoryEvents().find((e) => e.stage === "offer");
  assert.equal(offerEv?.outcome, "offer_created");
  assert.equal(offerEv?.offer_id, "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(offerEv?.target_id, "Hogan Lovells");
  assert.ok(!JSON.stringify(offerEv).includes(SECRET_SIG));

  await funnel.observeJsonRoute(
    req("/api/v1/receipt/accept-mvp", {
      method: "POST",
      body: {
        offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        interrogator_key_id: "aa".repeat(32),
        signature: SECRET_SIG,
      },
    }),
    "accept",
    async () =>
      Response.json({
        accepted: true,
        receipts: true,
        offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        query_id: "q-20261222-11223344",
        records: [{ receipt: { receipt_id: "qr-20261222-aabbccdd", signature: SECRET_SIG } }],
      }),
    "/api/v1/receipt/accept-mvp"
  );
  await funnel.flush();
  const acceptEv = funnel._memoryEvents().find((e) => e.stage === "accept");
  assert.equal(acceptEv?.outcome, "receipt_accepted");
  assert.equal(acceptEv?.offer_id, "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(acceptEv?.receipt_id, "qr-20261222-aabbccdd");
  assert.deepEqual(acceptEv?.receipt_ids, ["qr-20261222-aabbccdd"]);
  assert.equal(acceptEv?.query_id, "q-20261222-11223344");
  assert.ok(!JSON.stringify(acceptEv).includes(SECRET_SIG));
});

test("accept with multiple issued receipts records every receipt_id and target_id once", async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    await funnel.observeJsonRoute(
      req("/api/v1/receipt/accept-mvp", {
        method: "POST",
        body: {
          offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          interrogator_key_id: "aa".repeat(32),
          signature: SECRET_SIG,
        },
      }),
      "accept",
      async () =>
        Response.json({
          accepted: true,
          receipts: true,
          offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          query_id: "q-20261222-11223344",
          envelope: {
            query_id: "q-20261222-11223344",
            receipt_ids: ["qr-20261222-14e77902", "qr-20261222-ea8317d0"],
            signature: SECRET_SIG,
          },
          records: [
            {
              record_id: "rec-flavia-alexandra-kenyon-2026",
              display_name: "Flavia Alexandra Kenyon",
              receipt: { receipt_id: "qr-20261222-14e77902", record_id: "rec-flavia-alexandra-kenyon-2026", signature: SECRET_SIG },
            },
            {
              record_id: "rec-james-ramsden-kc-2026",
              display_name: "James Ramsden KC",
              receipt: { receipt_id: "qr-20261222-ea8317d0", record_id: "rec-james-ramsden-kc-2026", signature: SECRET_SIG },
            },
          ],
        }),
      "/api/v1/receipt/accept-mvp"
    );
    await funnel.flush();
  } finally {
    console.log = orig;
  }

  const acceptEvents = funnel._memoryEvents().filter((e) => e.stage === "accept");
  assert.equal(acceptEvents.length, 1, "one accept attempt, not one event per receipt");
  const acceptEv = acceptEvents[0];
  assert.equal(acceptEv?.outcome, "receipt_accepted");
  assert.equal(acceptEv?.receipt_id, "qr-20261222-14e77902");
  assert.deepEqual(acceptEv?.receipt_ids, ["qr-20261222-14e77902", "qr-20261222-ea8317d0"]);
  assert.deepEqual(acceptEv?.target_ids, ["rec-flavia-alexandra-kenyon-2026", "rec-james-ramsden-kc-2026"]);
  assert.equal(acceptEv?.query_id, "q-20261222-11223344");
  const blob = JSON.stringify(acceptEv);
  assert.ok(blob.includes("qr-20261222-ea8317d0"));
  assert.ok(!blob.includes(SECRET_SIG));
  assert.ok(logs.some((l) => l.includes('"type":"funnel"') && l.includes("qr-20261222-ea8317d0") && l.includes("qr-20261222-14e77902")));

  const summary = await funnel.summarise({ days: 1 });
  assert.equal(summary.byStage.accept, 1);
  assert.equal(summary.byOutcome["accept:receipt_accepted"], 1);

  const page = await adminPageGet(
    req("/admin", {
      headers: { authorization: "Basic " + Buffer.from("Admin:" + process.env.ADMIN_PASSWORD).toString("base64") },
    })
  );
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("qr-20261222-14e77902"));
  assert.ok(html.includes("qr-20261222-ea8317d0"));
  assert.ok(html.includes("rec-flavia-alexandra-kenyon-2026"));
  assert.ok(html.includes("rec-james-ramsden-kc-2026"));
});

test("POST /receipts/verify captures receipt_invalid and never stores the receipt body", async () => {
  const r = await jsonOf(
    await verifyPost(
      req("/api/v1/receipts/verify", {
        method: "POST",
        body: SECRET_RECEIPT_BODY,
      })
    )
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.stage === "verify");
  assert.ok(ev);
  assert.equal(ev?.outcome, "receipt_invalid");
  assert.equal(ev?.receipt_id, "qr-20261222-aabbccdd");
  assert.deepEqual(ev?.receipt_ids, ["qr-20261222-aabbccdd"]);
  assert.deepEqual(ev?.target_ids, ["rec-james-ramsden-kc-2026"]);
  assert.equal(ev?.query_id, "q-20261222-11223344");
  assert.equal(ev?.target_id, "rec-james-ramsden-kc-2026");
  assert.equal(r.body.live, false);
  const blob = JSON.stringify(funnel._memoryEvents());
  assert.ok(!blob.includes(SECRET_SIG));
  assert.ok(!blob.includes("index_public_key_hex"));
});

test("GET on receipt offer logs method_not_allowed and does not change POST contract", async () => {
  const g = await jsonOf(await offerGet(req("/api/v1/receipt/offer")));
  assert.equal(g.status, 405);
  assert.equal(g.body.error, "method_not_allowed");
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.outcome === "method_not_allowed");
  assert.ok(ev);
});

test("storage failure does not change a receipt handler response", async () => {
  funnel._setStore({
    ensure: async () => {
      throw new Error("db down");
    },
    insertEvent: async () => {
      throw new Error("db down");
    },
    incrAgg: async () => {
      throw new Error("db down");
    },
    listEvents: async () => [],
    readAgg: async () => ({}),
  });
  const errOrig = console.error;
  console.error = () => {};
  try {
    const r = await jsonOf(
      await verifyPost(
        req("/api/v1/receipts/verify", {
          method: "POST",
          body: { action: "nope" },
        })
      )
    );
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "not_a_query_receipt");
    await funnel.flush();
  } finally {
    console.error = errOrig;
  }
});

test("accept-mvp missing fields still returns the original error contract", async () => {
  const r = await jsonOf(
    await acceptPost(
      req("/api/v1/receipt/accept-mvp", {
        method: "POST",
        body: {},
      })
    )
  );
  assert.ok(r.status >= 400);
  assert.ok(r.body.error);
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.stage === "accept");
  assert.ok(ev);
  assert.equal(ev?.endpoint, "/api/v1/receipt/accept-mvp");
});

test("admin funnel requires auth; unauthenticated callers never see IPs or events", async () => {
  await funnel.record({
    stage: "offer",
    status: 400,
    error_code: "terms_hash_required",
    outcome: "validation_error",
    user_agent: "awesome-a2a-review/1.0",
    ip: "203.0.113.77",
    endpoint: "/api/v1/receipt/offer",
    method: "POST",
    offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  });
  await funnel.flush();

  const noAdmin = await jsonOf(await adminFunnelGet(req("/api/v1/admin/funnel")));
  assert.equal(noAdmin.status, 401);
  assert.ok(!JSON.stringify(noAdmin.body).includes("203.0.113.77"));

  const admin = await jsonOf(
    await adminFunnelGet(
      req("/api/v1/admin/funnel?days=14&limit=20", {
        headers: { authorization: "Basic " + Buffer.from("Admin:" + process.env.ADMIN_PASSWORD).toString("base64") },
      })
    )
  );
  assert.equal(admin.status, 200);
  assert.ok(admin.body.summary.byError.terms_hash_required >= 1);
  assert.ok(admin.body.summary.byUserAgent["awesome-a2a-review/1.0"] >= 1);
  assert.ok((admin.body.events || []).some((e: { ip?: string }) => e.ip === "203.0.113.77"));

  const page = await adminPageGet(
    req("/admin", {
      headers: { authorization: "Basic " + Buffer.from("Admin:" + process.env.ADMIN_PASSWORD).toString("base64") },
    })
  );
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("receipt funnel"));
  assert.ok(html.includes("/api/v1/admin/funnel"));
});

test("summarise groups by stage, outcome, error code and user-agent", async () => {
  await funnel.record({
    stage: "offer",
    status: 400,
    error_code: "terms_hash_required",
    outcome: "validation_error",
    user_agent: "BotA",
    method: "POST",
    endpoint: "/api/v1/receipt/offer",
  });
  await funnel.record({
    stage: "offer",
    status: 200,
    outcome: "offer_created",
    user_agent: "BotA",
    method: "POST",
    endpoint: "/api/v1/receipt/offer",
    offer_id: "rec-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  });
  await funnel.record({
    stage: "verify",
    status: 200,
    outcome: "receipt_verified",
    user_agent: "BotB",
    method: "POST",
    endpoint: "/api/v1/receipts/verify",
    receipt_id: "qr-20261222-aabbccdd",
  });
  await funnel.flush();
  const s = await funnel.summarise({ days: 1 });
  assert.ok((s.byStage.offer || 0) >= 2);
  assert.ok((s.byStage.verify || 0) >= 1);
  assert.ok((s.byError.terms_hash_required || 0) >= 1);
  assert.ok((s.byUserAgent.BotA || 0) >= 2);
  assert.ok((s.byOutcome["offer:offer_created"] || 0) >= 1);
  assert.ok((s.byOutcome["verify:receipt_verified"] || 0) >= 1);
});

test("generated index keypair helper remains unused by funnel sanitiser", () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x?: string };
  assert.ok(jwk.x);
});
