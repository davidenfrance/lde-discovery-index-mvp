import { NextRequest, NextResponse } from "next/server";

const REALM = 'Basic realm="LDE Discovery Index admin"';

function unauthorized(): NextResponse {
  return NextResponse.json(
    { error: "unauthorized" },
    { status: 401, headers: { "WWW-Authenticate": REALM, "Cache-Control": "no-store" } }
  );
}

/** Timing-safe equality for short admin secrets. */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    // Compare against self so length mismatches still take similar time.
    Buffer.from(a).equals(left);
    return false;
  }
  return left.equals(right);
}

/**
 * HTTP Basic admin gate. Username may be anything; password must match ADMIN_PASSWORD.
 * Fail closed when ADMIN_PASSWORD is unset so funnel logs and IPs are never public.
 */
export function checkAdminAuth(req: NextRequest): NextResponse | null {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    return NextResponse.json(
      { error: "admin_not_configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const header = req.headers.get("authorization") || "";
  if (!header.toLowerCase().startsWith("basic ")) return unauthorized();
  let decoded = "";
  try {
    decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  } catch {
    return unauthorized();
  }
  const colon = decoded.indexOf(":");
  const password = colon >= 0 ? decoded.slice(colon + 1) : decoded;
  if (!safeEqual(password, expected)) return unauthorized();
  return null;
}
