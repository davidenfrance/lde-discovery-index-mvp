# LDE Discovery Index MVP

Public host: **https://LondonAgenticNetwork.com** (www).
Vercel project host remains lde-discovery-index-mvp.vercel.app.

## Burned into the wallet (not on this host)
- Locator: https://www.londonagenticnetwork.com
- Index public key (with the locator)
- Wallet ID public key

## Endpoints
- GET https://www.londonagenticnetwork.com/api/v1/health
- GET https://www.londonagenticnetwork.com/api/v1/index-identity
- GET https://www.londonagenticnetwork.com/api/v1/records
- GET https://www.londonagenticnetwork.com/api/v1/records?firm=Hogan%20Lovells
- GET https://www.londonagenticnetwork.com/api/v1/records?task=criminal
- POST https://www.londonagenticnetwork.com/api/v1/records
- POST https://www.londonagenticnetwork.com/api/v1/records/{id}/revoke

Apex https://londonagenticnetwork.com redirects to www.

## Receipt funnel logging

Stage-by-stage receipt telemetry is stored in the same Neon Postgres database as capability records (`funnel_events` and `funnel_agg`, created automatically with `CREATE TABLE IF NOT EXISTS`) and mirrored as JSON `console.log` lines with `"type":"funnel"`. Discovery GETs (homepage, health, terms, identity, records, `/mcp` GET) are aggregated only. Every `POST /api/v1/receipt/offer`, `POST /api/v1/receipt/accept-mvp`, `POST /api/v1/receipts/verify`, and `POST /mcp` attempt is stored as its own event. Logs never include secrets, signatures, or raw signed receipt bodies. A storage write failure never rejects a receipt request. If `DATABASE_URL` is unset, events stay in memory for local dev and tests.

Inspect (HTTP Basic; password is `ADMIN_PASSWORD`):

- Admin HTML: `GET /admin`
- Admin JSON: `GET /api/v1/admin/funnel?days=14&limit=100`

Set `ADMIN_PASSWORD` in the environment. No extra paid services are required. Optional SQL is in `sql/funnel.sql`.
