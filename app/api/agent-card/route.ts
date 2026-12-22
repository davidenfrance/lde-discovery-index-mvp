import { NextRequest, NextResponse } from "next/server";
import { agentCard } from "@/lib/discovery-files";
import { recordDiscovery } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const path = new URL(req.url).pathname;
  try {
    recordDiscovery(req, path === "/api/agent-card" ? "/.well-known/agent-card.json" : path);
  } catch {
    /* fail-safe */
  }
  return NextResponse.json(agentCard(), {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
