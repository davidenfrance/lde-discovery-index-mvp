import { NextRequest } from "next/server";
import { handleMcp } from "@/lib/mcp";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleMcp(req);
}

export async function POST(req: NextRequest) {
  return handleMcp(req);
}
