import { NextRequest, NextResponse } from "next/server";
import { checkAdminAuth } from "@/lib/admin-auth";
import { inspect } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = checkAdminAuth(req);
  if (denied) return denied;
  try {
    const q = new URL(req.url).searchParams;
    const data = await inspect({
      days: Number(q.get("days") || 14),
      limit: Number(q.get("limit") || 100),
      admin: true,
    });
    return NextResponse.json(
      {
        days: data.summary.days,
        from: data.summary.from,
        to: data.summary.to,
        summary: data.summary,
        events: data.events,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Admin funnel inspection failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "funnel_failed" }, { status: 500 });
  }
}

export async function POST() {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}
