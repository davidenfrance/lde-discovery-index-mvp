import { NextRequest, NextResponse } from "next/server";
import { robotsTxt } from "@/lib/discovery-files";
import { recordDiscovery } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    recordDiscovery(req, "/robots.txt");
  } catch {
    /* fail-safe */
  }
  return new NextResponse(robotsTxt(), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
