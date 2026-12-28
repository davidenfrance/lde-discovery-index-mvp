// MCP dual-era tests: 2025-06-18 initialize and 2026-07-28 server/discover.
// Read-only tools only. Does not create receipt offers, receipts, or enquiries.
// Run: npm test

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { DELETE as mcpDelete, GET as mcpGet, OPTIONS as mcpOptions, POST as mcpPost } from "../app/api/mcp/route";
import * as funnel from "../lib/funnel-log";
import { handleMcp, MCP_ALLOW, MCP_PROTOCOL, MCP_PROTOCOL_MODERN } from "../lib/mcp";

delete process.env.DATABASE_URL;
process.env.INDEX_ID = "lde-discovery-index-mvp";
process.env.INDEX_PUBLIC_KEY_HEX = "11".repeat(32);
funnel._forceMemory(true);

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_MODERN,
  "io.modelcontextprotocol/clientInfo": { name: "ExampleClient", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function req(body?: unknown, headers: Record<string, string> = {}, method = "POST") {
  return new NextRequest("http://localhost/mcp", {
    method,
    headers: {
      "content-type": "application/json",
      "user-agent": "mcp-test-agent/1.0",
      "x-forwarded-for": "203.0.113.10",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function modernHeaders(method: string, name?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "mcp-protocol-version": MCP_PROTOCOL_MODERN,
    "mcp-method": method,
  };
  if (name) headers["mcp-name"] = name;
  return headers;
}

async function jsonOf(res: Response) {
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeEach(() => {
  funnel._reset();
  funnel._forceMemory(true);
});

afterEach(() => {
  funnel._reset();
});

test("legacy initialize handshake is unchanged", async () => {
  const r = await jsonOf(
    await mcpPost(
      req({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "legacy-client", version: "1.0.0" } },
      })
    )
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.result.protocolVersion, MCP_PROTOCOL);
  assert.equal(r.body.result.serverInfo.name, "lde-discovery-index");
  assert.equal(r.body.result.capabilities.tools.listChanged, false);
  assert.equal(r.body.result.resultType, undefined);
});

test("legacy tools/list and ping keep the 2025-06-18 result shape", async () => {
  const listed = await jsonOf(await mcpPost(req({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })));
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.result.tools.map((t: { name: string }) => t.name),
    ["index_identity", "index_terms", "list_records", "receipt_offer", "accept_receipt", "verify_receipt"]
  );
  assert.equal(listed.body.result.resultType, undefined);

  const ping = await jsonOf(await mcpPost(req({ jsonrpc: "2.0", id: 3, method: "ping" })));
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.body.result, {});
});

test("legacy tools/call can read terms without creating a receipt", async () => {
  const r = await jsonOf(
    await mcpPost(req({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "index_terms", arguments: {} } }))
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.result.isError, false);
  const payload = JSON.parse(r.body.result.content[0].text);
  assert.equal(payload.terms_id, "LDEDI-TERMS-1.0");
  assert.equal(r.body.result.resultType, undefined);
});

test("server/discover returns supported versions, tools capability, and server identity", async () => {
  const r = await jsonOf(
    await mcpPost(
      req(
        {
          jsonrpc: "2.0",
          id: "discover-1",
          method: "server/discover",
          params: { _meta: MODERN_META },
        },
        modernHeaders("server/discover")
      )
    )
  );
  assert.equal(r.status, 200);
  assert.equal(r.body.result.resultType, "complete");
  assert.deepEqual(r.body.result.supportedVersions, [MCP_PROTOCOL_MODERN, MCP_PROTOCOL]);
  assert.equal(r.body.result.capabilities.tools.listChanged, false);
  assert.equal(r.body.result._meta["io.modelcontextprotocol/serverInfo"].name, "lde-discovery-index");
  assert.equal(r.body.result.cacheScope, "public");
  assert.equal(typeof r.body.result.ttlMs, "number");
  assert.match(r.body.result.instructions, /English Common Law/);
  assert.match(r.body.result.instructions, /\$0 charged/);
  await funnel.flush();
  const ev = funnel._memoryEvents().find((e) => e.rpc_method === "server/discover");
  assert.ok(ev);
  assert.equal(ev?.client_name, "ExampleClient");
  assert.equal(ev?.client_version, "1.0.0");
  assert.equal(ev?.outcome, "ok");
});

test("bare server/discover without modern headers still returns DiscoverResult", async () => {
  const r = await jsonOf(await mcpPost(req({ jsonrpc: "2.0", id: "discover-bare", method: "server/discover" })));
  assert.equal(r.status, 200);
  assert.equal(r.body.result.resultType, "complete");
  assert.ok(r.body.result.supportedVersions.includes(MCP_PROTOCOL_MODERN));
});

test("modern tools/list and tools/call succeed after discovery", async () => {
  const listed = await jsonOf(
    await mcpPost(
      req({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: MODERN_META } }, modernHeaders("tools/list"))
    )
  );
  assert.equal(listed.status, 200);
  assert.equal(listed.body.result.resultType, "complete");
  assert.equal(listed.body.result.cacheScope, "public");
  assert.ok(listed.body.result.tools.some((t: { name: string }) => t.name === "list_records"));

  const called = await jsonOf(
    await mcpPost(
      req(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "index_terms", arguments: {}, _meta: MODERN_META },
        },
        modernHeaders("tools/call", "index_terms")
      )
    )
  );
  assert.equal(called.status, 200);
  assert.equal(called.body.result.resultType, "complete");
  assert.equal(called.body.result.isError, false);
  const payload = JSON.parse(called.body.result.content[0].text);
  assert.equal(payload.terms_id, "LDEDI-TERMS-1.0");
});

test("modern request with an unsupported version returns UnsupportedProtocolVersionError", async () => {
  const r = await jsonOf(
    await mcpPost(
      req(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "1900-01-01",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
        { "mcp-protocol-version": "1900-01-01", "mcp-method": "tools/list" }
      )
    )
  );
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, -32022);
  assert.deepEqual(r.body.error.data.supported, [MCP_PROTOCOL_MODERN, MCP_PROTOCOL]);
  assert.equal(r.body.error.data.requested, "1900-01-01");
});

test("modern tools/call rejects a mismatched Mcp-Name header", async () => {
  const r = await jsonOf(
    await mcpPost(
      req(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: "index_terms", arguments: {}, _meta: MODERN_META },
        },
        modernHeaders("tools/call", "list_records")
      )
    )
  );
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, -32020);
});

test("legacy unknown methods stay method-not-found without requiring modern headers", async () => {
  const r = await jsonOf(await mcpPost(req({ jsonrpc: "2.0", id: 9, method: "resources/list", params: {} })));
  assert.equal(r.status, 200);
  assert.equal(r.body.error.code, -32601);
});

test("GET /mcp still advertises the initialize protocol and lists supported versions", async () => {
  const r = await jsonOf(await mcpGet(req(undefined, {}, "GET")));
  assert.equal(r.status, 200);
  assert.equal(r.body.protocol, MCP_PROTOCOL);
  assert.deepEqual(r.body.supportedVersions, [MCP_PROTOCOL_MODERN, MCP_PROTOCOL]);
});

function assertMcpTransportHeaders(res: Response) {
  assert.equal(res.headers.get("allow"), MCP_ALLOW);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-methods"), MCP_ALLOW);
  assert.match(res.headers.get("access-control-allow-headers") || "", /Mcp-Session-Id/);
  assert.match(res.headers.get("access-control-allow-headers") || "", /MCP-Protocol-Version/);
}

test("DELETE /mcp returns 204 with or without Mcp-Session-Id and is not a funnel event", async () => {
  const bare = await mcpDelete(req(undefined, {}, "DELETE"));
  assert.equal(bare.status, 204);
  assert.equal(await bare.text(), "");
  assertMcpTransportHeaders(bare);

  const withSession = await mcpDelete(req(undefined, { "mcp-session-id": "sess-test-1" }, "DELETE"));
  assert.equal(withSession.status, 204);
  assert.equal(await withSession.text(), "");
  assertMcpTransportHeaders(withSession);

  await funnel.flush();
  assert.equal(funnel._memoryEvents().length, 0);
  const summary = await funnel.summarise({ days: 1 });
  assert.equal(summary.attempts, 0);
  assert.equal(summary.byStage.mcp || 0, 0);
  assert.equal(summary.byStage.discovery || 0, 0);
  assert.equal(summary.discovery["/mcp"] || 0, 0);
});

test("OPTIONS /mcp returns 204 with Allow and CORS headers and is not a funnel event", async () => {
  const res = await mcpOptions(
    req(undefined, { origin: "https://example.test", "access-control-request-method": "POST" }, "OPTIONS")
  );
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assertMcpTransportHeaders(res);
  assert.match(res.headers.get("access-control-allow-methods") || "", /DELETE/);
  assert.match(res.headers.get("access-control-allow-methods") || "", /OPTIONS/);

  await funnel.flush();
  assert.equal(funnel._memoryEvents().length, 0);
  const summary = await funnel.summarise({ days: 1 });
  assert.equal(summary.attempts, 0);
  assert.equal(summary.byStage.mcp || 0, 0);
  assert.equal(summary.discovery["/mcp"] || 0, 0);
});

test("PUT and PATCH /mcp stay 405 Method Not Allowed", async () => {
  for (const method of ["PUT", "PATCH"]) {
    const r = await jsonOf(await handleMcp(req(undefined, {}, method)));
    assert.equal(r.status, 405);
    assert.equal(r.body.error, "method_not_allowed");
  }
});

test("GET and POST /mcp still work after DELETE and OPTIONS support", async () => {
  const g = await jsonOf(await mcpGet(req(undefined, {}, "GET")));
  assert.equal(g.status, 200);
  assert.equal(g.body.transport, "streamable-http");

  const listed = await jsonOf(await mcpPost(req({ jsonrpc: "2.0", id: 10, method: "tools/list", params: {} })));
  assert.equal(listed.status, 200);
  assert.ok(listed.body.result.tools.some((t: { name: string }) => t.name === "index_identity"));

  const modern = await jsonOf(
    await mcpPost(
      req({ jsonrpc: "2.0", id: 11, method: "tools/list", params: { _meta: MODERN_META } }, modernHeaders("tools/list"))
    )
  );
  assert.equal(modern.status, 200);
  assert.equal(modern.body.result.resultType, "complete");
});
