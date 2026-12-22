import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as robotsGet } from "../app/robots.txt/route";
import { GET as sitemapGet } from "../app/sitemap.xml/route";
import { GET as llmsGet } from "../app/llms.txt/route";
import { GET as agentCardGet } from "../app/api/agent-card/route";
import { GET as adminFunnelGet } from "../app/api/v1/admin/funnel/route";
import { GET as adminPageGet } from "../app/admin/route";
import { agentCard, llmsTxt, robotsTxt, sitemapXml } from "../lib/discovery-files";
import { termsHash } from "../lib/terms";
import nextConfig from "../next.config";

function req(url: string) {
  return new NextRequest("http://localhost" + url, { method: "GET" });
}

test("robots.txt allows public crawl and hides admin", async () => {
  const text = robotsTxt();
  assert.match(text, /User-agent: \*/);
  assert.match(text, /Allow: \//);
  assert.match(text, /Disallow: \/admin/);
  assert.match(text, /Disallow: \/api\/v1\/admin\//);
  assert.match(text, /Sitemap: https:\/\/www\.londonagenticnetwork\.com\/sitemap\.xml/);
  const res = await robotsGet(req("/robots.txt"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/plain/);
  assert.equal(await res.text(), text);
});

test("sitemap.xml lists public pages and discovery endpoints only", async () => {
  const xml = sitemapXml();
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  for (const path of [
    "https://www.londonagenticnetwork.com/",
    "https://www.londonagenticnetwork.com/llms.txt",
    "https://www.londonagenticnetwork.com/api/v1/health",
    "https://www.londonagenticnetwork.com/api/v1/terms",
    "https://www.londonagenticnetwork.com/api/v1/index-identity",
    "https://www.londonagenticnetwork.com/api/v1/records",
    "https://www.londonagenticnetwork.com/mcp",
    "https://www.londonagenticnetwork.com/.well-known/agent-card.json",
  ]) {
    assert.ok(xml.includes(`<loc>${path}</loc>`), path);
  }
  assert.equal(xml.includes("/admin"), false);
  assert.equal(xml.includes("/api/v1/admin"), false);
  const res = await sitemapGet(req("/sitemap.xml"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /xml/);
});

test("llms.txt describes the index, counsel, and receipt endpoints", async () => {
  const text = llmsTxt();
  assert.match(text, /London Digital Escrow Discovery Index/);
  assert.match(text, /rec-james-ramsden-kc-2026/);
  assert.match(text, /Office of James Ramsden KC/);
  assert.match(text, /rec-flavia-kenyon-2026/);
  assert.match(text, /33 Chambers/);
  assert.match(text, /POST https:\/\/www\.londonagenticnetwork\.com\/api\/v1\/receipt\/offer/);
  assert.match(text, /POST https:\/\/www\.londonagenticnetwork\.com\/mcp/);
  const res = await llmsGet(req("/llms.txt"));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), text);
});

test("agent card is valid JSON with required A2A fields and aliases", async () => {
  const card = agentCard();
  for (const key of [
    "name",
    "description",
    "version",
    "supportedInterfaces",
    "capabilities",
    "defaultInputModes",
    "defaultOutputModes",
    "skills",
  ]) {
    assert.ok(key in card, key);
  }
  assert.ok(card.supportedInterfaces.length >= 1);
  assert.ok(card.skills.length >= 1);
  const res = await agentCardGet(req("/.well-known/agent-card.json"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.name, card.name);
  const rewrites = (await nextConfig.rewrites?.()) || [];
  const sources = rewrites.map((row) => row.source);
  for (const path of [
    "/.well-known/agent-card.json",
    "/.well-known/agent.json",
    "/agent.json",
    "/.well-known/a2a/agent-card.json",
  ]) {
    assert.ok(sources.includes(path), path);
  }
});

test("admin routes stay protected after discovery files are added", async () => {
  process.env.ADMIN_PASSWORD = "test-admin-funnel-pw";
  const funnel = await adminFunnelGet(req("/api/v1/admin/funnel"));
  assert.equal(funnel.status, 401);
  const page = await adminPageGet(req("/admin"));
  assert.equal(page.status, 401);
});

test("terms hash is unchanged by discovery-file work", () => {
  assert.equal(termsHash(), "6c21b75425fa444701baa7d05059dbb2fc5b02358f8ba235a4ae9a5053e65b85");
});
