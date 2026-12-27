import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { clearSessionCookie } from "@/cloud/server/http";

export const runtime = "nodejs";

export function POST(request: NextRequest) {
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response, request);
  return response;
}
