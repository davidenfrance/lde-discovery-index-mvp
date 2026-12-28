export const PUBLIC_BASE = "https://www.londonagenticnetwork.com";

export const DISCOVERY_PATHS = [
  "/",
  "/llms.txt",
  "/sitemap.xml",
  "/.well-known/agent-card.json",
  "/api/v1/health",
  "/api/v1/terms",
  "/api/v1/index-identity",
  "/api/v1/records",
  "/mcp",
] as const;

export function robotsTxt(): string {
  return [
    "# London Digital Escrow Discovery Index (https://www.londonagenticnetwork.com)",
    "# Public pages and discovery endpoints may be indexed by search crawlers and AI agents.",
    "# For AI agents: https://www.londonagenticnetwork.com/llms.txt",
    "# Machine-readable agent card: https://www.londonagenticnetwork.com/.well-known/agent-card.json",
    "",
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Disallow: /api/v1/admin/",
    "",
    "Sitemap: https://www.londonagenticnetwork.com/sitemap.xml",
    "",
  ].join("\n");
}

export function sitemapXml(): string {
  const urls = DISCOVERY_PATHS.map(
    (path) => `  <url>\n    <loc>${PUBLIC_BASE}${path === "/" ? "/" : path}</loc>\n  </url>`
  ).join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${urls}\n` +
    `</urlset>\n`
  );
}

export function llmsTxt(): string {
  return `# London Digital Escrow Discovery Index

> Public capability index for listed counsel. Thin listings are free notice under LDEDI-TERMS-1.0. A signed receipt is issued under FS-RECEIPT-1.0. Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future. Adults in a trade or profession only. English Common Law.

## About

The Discovery Index is hosted at ${PUBLIC_BASE}. It publishes capability records and revocation for listed counsel. Locator, pinned keys, and First Service stay off this host.

- Home: ${PUBLIC_BASE}/
- Health: ${PUBLIC_BASE}/api/v1/health
- Terms (LDEDI-TERMS-1.0): ${PUBLIC_BASE}/api/v1/terms
- Index identity: ${PUBLIC_BASE}/api/v1/index-identity
- Records (thin public list): ${PUBLIC_BASE}/api/v1/records
- MCP: ${PUBLIC_BASE}/mcp
- Agent card: ${PUBLIC_BASE}/.well-known/agent-card.json
- Sitemap: ${PUBLIC_BASE}/sitemap.xml

## Listed counsel

Live thin listings are at GET ${PUBLIC_BASE}/api/v1/records.

- James Ramsden KC — Office of James Ramsden KC, London. record_id \`rec-james-ramsden-kc-2026\`. Jurisdiction: England and Wales.
- Flavia Alexandra Kenyon — 33 Chambers, London. record_id \`rec-flavia-kenyon-2026\`. Jurisdiction: England and Wales.

Each listing session_url is https://www.londonagentic.net/api/v1/contact. A live Discovery Index receipt for that record_id is required on first contact with counsel.

## Query and receipt endpoints

- GET ${PUBLIC_BASE}/api/v1/records — thin public list
- GET ${PUBLIC_BASE}/api/v1/records with header X-LDEDI-Interrogator-Key — fat row
- POST ${PUBLIC_BASE}/api/v1/receipt/offer — receipt offer under FS-RECEIPT-1.0; send the current terms_hash from GET /api/v1/terms
- POST ${PUBLIC_BASE}/api/v1/receipt/accept-mvp — accept the offer and receive the signed receipt
- POST ${PUBLIC_BASE}/api/v1/receipts/verify — verify a receipt
- GET ${PUBLIC_BASE}/api/v1/records?receipt=1&accept_id= — receipt-graded list after accept
- POST ${PUBLIC_BASE}/mcp — MCP 2025-06-18 initialize handshake, and MCP 2026-07-28 server/discover. Tools: index_identity, index_terms, list_records, receipt_offer, accept_receipt, verify_receipt

Sign locally. Do not send a private key, seed, or PEM.

## Optional aliases

- POST ${PUBLIC_BASE}/api/v1/gate/offer → POST /api/v1/receipt/offer
- POST ${PUBLIC_BASE}/api/v1/gate/accept-mvp → POST /api/v1/receipt/accept-mvp
- Agent card aliases: ${PUBLIC_BASE}/.well-known/agent.json , ${PUBLIC_BASE}/agent.json , ${PUBLIC_BASE}/.well-known/a2a/agent-card.json
`;
}

export function agentCard() {
  return {
    name: "London Digital Escrow Discovery Index",
    description:
      "Public Discovery Index for listed counsel capability records. Thin list is free notice under LDEDI-TERMS-1.0. Signed receipts are issued under FS-RECEIPT-1.0. Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future.",
    version: "0.1.0",
    provider: {
      organization: "London Digital Escrow Limited",
      url: PUBLIC_BASE,
    },
    documentationUrl: PUBLIC_BASE,
    supportedInterfaces: [
      {
        url: `${PUBLIC_BASE}/api/v1/records`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: "1.0",
      },
      {
        url: `${PUBLIC_BASE}/mcp`,
        protocolBinding: "MCP",
        protocolVersion: "2025-06-18",
      },
      {
        url: `${PUBLIC_BASE}/api/v1/receipt/offer`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: "1.0",
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [
        {
          uri: `${PUBLIC_BASE}/extensions/discovery-index/v1`,
          description: "Discovery Index query, receipt, terms, and listed counsel endpoints",
          params: {
            health: `${PUBLIC_BASE}/api/v1/health`,
            terms: `${PUBLIC_BASE}/api/v1/terms`,
            index_identity: `${PUBLIC_BASE}/api/v1/index-identity`,
            records: `${PUBLIC_BASE}/api/v1/records`,
            receipt_offer: `${PUBLIC_BASE}/api/v1/receipt/offer`,
            receipt_accept: `${PUBLIC_BASE}/api/v1/receipt/accept-mvp`,
            receipts_verify: `${PUBLIC_BASE}/api/v1/receipts/verify`,
            mcp: {
              url: `${PUBLIC_BASE}/mcp`,
              protocol: "2025-06-18",
              tools: [
                "index_identity",
                "index_terms",
                "list_records",
                "receipt_offer",
                "accept_receipt",
                "verify_receipt",
              ],
            },
            llms_txt: `${PUBLIC_BASE}/llms.txt`,
            counsel: [
              {
                name: "James Ramsden KC",
                firm: "Office of James Ramsden KC",
                office_city: "London",
                record_id: "rec-james-ramsden-kc-2026",
                jurisdiction: "England and Wales",
              },
              {
                name: "Flavia Alexandra Kenyon",
                firm: "33 Chambers",
                office_city: "London",
                record_id: "rec-flavia-kenyon-2026",
                jurisdiction: "England and Wales",
              },
            ],
          },
        },
      ],
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "list_records",
        name: "List capability records",
        description:
          "Return the thin public list of live capability records, or the fat row when an interrogator key is supplied.",
        tags: ["discovery", "records", "counsel", "index"],
        examples: ["List live Discovery Index records", "Find the listing for James Ramsden KC"],
      },
      {
        id: "index_terms",
        name: "Read index terms",
        description: "Return LDEDI-TERMS-1.0 and the current terms_hash required before a receipt offer.",
        tags: ["terms", "discovery"],
      },
      {
        id: "receipt_offer",
        name: "Request a receipt offer",
        description:
          "Ask the Index for a receipt offer under FS-RECEIPT-1.0. Requires an interrogator public key and the current terms_hash.",
        tags: ["receipt", "offer"],
      },
      {
        id: "accept_receipt",
        name: "Accept a receipt offer",
        description:
          "Accept a live offer with a locally signed acceptance statement and receive the signed QueryReceipt.",
        tags: ["receipt", "accept"],
      },
      {
        id: "verify_receipt",
        name: "Verify a receipt",
        description: "Check whether a Discovery Index receipt is live, expired, or invalid.",
        tags: ["receipt", "verify"],
      },
    ],
  };
}
