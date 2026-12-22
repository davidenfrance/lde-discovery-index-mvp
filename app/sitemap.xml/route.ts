import { NextRequest, NextResponse } from "next/server";
import { sitemapXml } from "@/lib/discovery-files";
import { recordDiscovery } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    recordDiscovery(req, "/sitemap.xml");
  } catch {
    /* fail-safe */
  }
  return new NextResponse(sitemapXml(), {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
