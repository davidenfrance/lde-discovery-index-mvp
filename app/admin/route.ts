import { NextRequest, NextResponse } from "next/server";
import { checkAdminAuth } from "@/lib/admin-auth";
import { inspect } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

function esc(value: unknown): string {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string)
  );
}

function countRows(obj: Record<string, number> | undefined): string {
  const rows = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '<tr><td colspan="2">None yet</td></tr>';
  return rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
}

function listIds(row: Record<string, unknown>, singular: string, plural: string): string {
  const many = row[plural];
  if (Array.isArray(many) && many.length) {
    const ids = many.map((v) => (v == null || v === "" ? "" : String(v))).filter(Boolean);
    if (ids.length) return ids.join(", ");
  }
  const one = row[singular];
  return one == null || one === "" ? "" : String(one);
}

function offerReceiptCell(row: Record<string, unknown>): string {
  const offer = row.offer_id == null || row.offer_id === "" ? "" : String(row.offer_id);
  const receipts = listIds(row, "receipt_id", "receipt_ids");
  if (offer && receipts) return offer + " / " + receipts;
  return offer || receipts || "—";
}

export async function GET(req: NextRequest) {
  const denied = checkAdminAuth(req);
  if (denied) {
    const headers = new Headers(denied.headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    const status = denied.status;
    const message = status === 503 ? "Admin is not configured." : "Authentication required.";
    return new NextResponse(`<!doctype html><html><body><p>${message}</p></body></html>`, { status, headers });
  }

  let funnel: Awaited<ReturnType<typeof inspect>> | null = null;
  try {
    funnel = await inspect({ days: 14, admin: true, limit: 40 });
  } catch (err) {
    console.error("Admin funnel unavailable", err instanceof Error ? err.message : err);
  }

  const events = ((funnel && funnel.events) || [])
    .map((e) => {
      const row = e as Record<string, unknown>;
      return `<tr>
        <td>${esc(row.at)}</td>
        <td>${esc(row.stage)}</td>
        <td>${esc(row.endpoint)}</td>
        <td>${esc(row.status)}</td>
        <td>${esc(row.outcome)}</td>
        <td>${esc(row.error_code || "—")}</td>
        <td>${esc(listIds(row, "target_id", "target_ids") || "—")}</td>
        <td>${esc(offerReceiptCell(row))}</td>
        <td>${esc(row.user_agent || "—")}</td>
        <td>${esc(row.ip || "—")}</td>
      </tr>`;
    })
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Discovery Index funnel</title>
  <style>
    body { font-family: Arial, sans-serif; max-width: 1100px; margin: 32px auto; color: #174873; }
    table { border-collapse: collapse; width: 100%; margin: 0 0 24px; }
    th, td { border: 1px solid #c5d4e4; padding: 6px 8px; text-align: left; font-size: 13px; }
    th { background: #eef4fa; }
    code { background: #f4f7fb; padding: 1px 4px; }
  </style>
</head>
<body>
  <h1>Discovery Index receipt funnel</h1>
  <p>Last 14 days. JSON: <code>GET /api/v1/admin/funnel?days=14&amp;limit=100</code> (same admin login). Discovery GETs are aggregated; receipt POSTs are listed individually. No signed receipt bodies or secrets are stored.</p>
  <h2>Drop-off by stage</h2>
  <table><thead><tr><th>Stage</th><th>Attempts</th></tr></thead><tbody>${countRows(funnel?.summary.byStage)}</tbody></table>
  <h2>Outcomes</h2>
  <table><thead><tr><th>Outcome</th><th>Count</th></tr></thead><tbody>${countRows(funnel?.summary.byOutcome)}</tbody></table>
  <h2>Error codes</h2>
  <table><thead><tr><th>Error code</th><th>Count</th></tr></thead><tbody>${countRows(funnel?.summary.byError)}</tbody></table>
  <h2>User-agents</h2>
  <table><thead><tr><th>User-agent</th><th>Count</th></tr></thead><tbody>${countRows(funnel?.summary.byUserAgent)}</tbody></table>
  <h2>Discovery GETs</h2>
  <table><thead><tr><th>Endpoint</th><th>Count</th></tr></thead><tbody>${countRows(funnel?.summary.discovery)}</tbody></table>
  <h2>Recent events (last 40)</h2>
  <table>
    <thead><tr><th>Time (UTC)</th><th>Stage</th><th>Endpoint</th><th>Status</th><th>Outcome</th><th>Error</th><th>Target</th><th>Offer / receipt</th><th>User-agent</th><th>IP</th></tr></thead>
    <tbody>${events || '<tr><td colspan="10">No funnel events yet</td></tr>'}</tbody>
  </table>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
