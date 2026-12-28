import { headers } from "next/headers";
import { recordDiscovery } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export default async function Home() {
  try {
    const h = await headers();
    recordDiscovery({ headers: h, method: "GET", url: "/" }, "/");
  } catch {
    /* fail-safe */
  }
  return (
    <main style={{ fontFamily: "Arial, sans-serif", maxWidth: 720, margin: "40px auto", color: "#174873" }}>
      <h1>LDE Discovery Index MVP</h1>
      <p>Capability records and revocation. No wallet allow-list. Wallet ID public key is bound on each record.</p>
      <p>Thin list is free notice under LDEDI-TERMS-1.0. English Common Law. Adults in a trade or profession only. Not a service for children. A look is not a Receipt.</p>
      <p>Fat row needs an interrogator key. A signed receipt is issued under FS-RECEIPT-1.0 on POST /api/v1/receipt/accept-mvp. Receipts are currently issued free of charge ($0 charged); a fee may be introduced in future.</p>
      <p>The same receipt steps are available over MCP at POST /mcp. Call index_terms, then receipt_offer, sign locally, then accept_receipt. Do not send a private key, seed, or PEM.</p>
      <ul>
        <li>GET /api/v1/health</li>
        <li>GET /api/v1/terms</li>
        <li>GET /api/v1/index-identity</li>
        <li>GET /api/v1/records (thin)</li>
        <li>GET /api/v1/records with X-LDEDI-Interrogator-Key (fat)</li>
        <li>POST /api/v1/receipt/offer</li>
        <li>POST /api/v1/receipt/accept-mvp</li>
        <li>POST /mcp (MCP 2025-06-18 initialize, MCP 2026-07-28 server/discover: index_terms, receipt_offer, accept_receipt, verify_receipt)</li>
        <li>GET /api/v1/records?receipt=1&accept_id=</li>
        <li>POST /api/v1/records (signed with Wallet ID key)</li>
        <li>POST /api/v1/records/{"{id}"}/revoke</li>
      </ul>
      <p>Verified. Validated. Vested.</p>
    </main>
  );
}
