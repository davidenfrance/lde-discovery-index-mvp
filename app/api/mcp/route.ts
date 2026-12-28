import { NextRequest } from "next/server";
import { handleMcp } from "@/lib/mcp";
import { observeDiscovery, observeJsonRoute } from "@/lib/funnel-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return observeDiscovery(req, "/mcp", () => handleMcp(req));
}

export async function POST(req: NextRequest) {
  return observeJsonRoute(req, "mcp", () => handleMcp(req), "/mcp");
}

export async function DELETE(req: NextRequest) {
  return handleMcp(req);
}

export async function OPTIONS(req: NextRequest) {
  return handleMcp(req);
}
