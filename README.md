# LDE Discovery Index MVP

Public host: **https://LondonAgenticNetwork.com** (www).
Vercel project host remains lde-discovery-index-mvp.vercel.app.

## Burned into the wallet (not on this host)
- Locator: https://www.londonagenticnetwork.com
- Index public key (with the locator)
- Wallet ID public key

## MCP
POST `/mcp` accepts the 2025-06-18 `initialize` handshake and the 2026-07-28 `server/discover` method. Both eras can list and call the same tools. `DELETE /mcp` ends a Streamable HTTP session with 204 No Content, with or without `Mcp-Session-Id`. `OPTIONS /mcp` returns 204 with `Allow` and CORS headers. Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future.

## Endpoints
- GET https://www.londonagenticnetwork.com/api/v1/health
- GET https://www.londonagenticnetwork.com/api/v1/index-identity
- GET https://www.londonagenticnetwork.com/api/v1/records
- GET https://www.londonagenticnetwork.com/api/v1/records?firm=Hogan%20Lovells
- GET https://www.londonagenticnetwork.com/api/v1/records?task=criminal
- POST https://www.londonagenticnetwork.com/api/v1/records
- POST https://www.londonagenticnetwork.com/api/v1/records/{id}/revoke
- GET https://www.londonagenticnetwork.com/robots.txt
- GET https://www.londonagenticnetwork.com/sitemap.xml
- GET https://www.londonagenticnetwork.com/llms.txt
- GET https://www.londonagenticnetwork.com/.well-known/agent-card.json
  (aliases: `/.well-known/agent.json`, `/agent.json`, `/.well-known/a2a/agent-card.json`)

Apex https://londonagenticnetwork.com redirects to www.

## Receipt funnel logging

Stage-by-stage receipt telemetry is stored in the same Neon Postgres database as capability records (`funnel_events` and `funnel_agg`, created automatically with `CREATE TABLE IF NOT EXISTS`) and mirrored as JSON `console.log` lines with `"type":"funnel"`. Discovery GETs (homepage, health, terms, identity, records, `/mcp` GET) are aggregated only. Every `POST /api/v1/receipt/offer`, `POST /api/v1/receipt/accept-mvp`, `POST /api/v1/receipts/verify`, and `POST /mcp` attempt is stored as its own event. When accept issues more than one receipt, that single accept event records every issued `receipt_id` in `receipt_ids` and the matching `record_id` in `target_ids`, so later verify events can be matched without counting the accept twice. Logs never include secrets, signatures, or raw signed receipt bodies. A storage write failure never rejects a receipt request. If `DATABASE_URL` is unset, events stay in memory for local dev and tests.

Inspect (HTTP Basic; password is `ADMIN_PASSWORD`):

- Admin HTML: `GET /admin`
- Admin JSON: `GET /api/v1/admin/funnel?days=14&limit=100`

Set `ADMIN_PASSWORD` in the environment. No extra paid services are required. Optional SQL is in `sql/funnel.sql`.

## Listing metadata

Thin-list `firm`, `office_city`, and `verification` are read from `capability_records.evidence`. James Ramsden KC (`rec-james-ramsden-kc-2026`) is backfilled to `Office of James Ramsden KC`, `London`, and `lde` when those keys are blank. `ensureSchema()` runs that idempotent UPDATE on the first records request after deploy, so the live Neon row updates automatically. Optional SQL is in `sql/listing-metadata.sql`. Listing signatures, receipt rules, and terms hashes are unchanged: those evidence keys are not part of the wallet publish payload.
