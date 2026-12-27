import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { verifySessionToken, SESSION_COOKIE, CHALLENGE_COOKIE } from "./auth";
import { CloudNotConfiguredError, requireAuthSecret, resolveAuthSecret } from "./config";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

export function requestOrigin(request: NextRequest): string {
  return originFromHeaders(request.headers, request.nextUrl.origin);
}

export function originFromHeaders(headers: Pick<Headers, "get">, fallback = "http://localhost:3000"): string {
  const forwardedHost = headers.get("x-forwarded-host");
  const host = forwardedHost?.split(",", 1)[0]?.trim() ?? headers.get("host");
  const forwardedProto = headers.get("x-forwarded-proto");
  const proto = forwardedProto?.split(",", 1)[0]?.trim();
  if (host) {
    let fallbackProto = "http";
    try {
      fallbackProto = new URL(fallback).protocol.replace(/:$/, "");
    } catch {
      // Use HTTP as the local fallback.
    }
    return `${proto ?? (fallback.startsWith("https://") ? "https" : fallbackProto)}://${host}`;
  }
  try {
    return new URL(fallback).origin;
  } catch {
    return fallback;
  }
}

export function requestRpID(request: NextRequest): string {
  return new URL(requestOrigin(request)).hostname;
}

export function requireSessionUserId(request: NextRequest): string {
  const secret = requireAuthSecret();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) throw new HttpError(401, "Sign in with a passkey to use cloud sync");
  const session = verifySessionToken(token, secret);
  if (!session) throw new HttpError(401, "Your cloud session has expired. Sign in again.");
  return session.userId;
}

export function optionalSessionUserId(request: NextRequest): string | null {
  const secret = resolveAuthSecret();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!secret || !token) return null;
  return verifySessionToken(token, secret)?.userId ?? null;
}

export function isSecureRequest(request: NextRequest): boolean {
  return requestOrigin(request).startsWith("https://");
}

export function setSessionCookie(response: NextResponse, request: NextRequest, token: string): void {
  response.cookies.set(SESSION_COOKIE, token, {
    maxAge: 30 * 24 * 60 * 60,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
  });
}

export function clearSessionCookie(response: NextResponse, request: NextRequest): void {
  response.cookies.set(SESSION_COOKIE, "", {
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
  });
}

export function setChallengeCookie(response: NextResponse, request: NextRequest, token: string): void {
  response.cookies.set(CHALLENGE_COOKIE, token, {
    maxAge: 5 * 60,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
  });
}

export function clearChallengeCookie(response: NextResponse, request: NextRequest): void {
  response.cookies.set(CHALLENGE_COOKIE, "", {
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
  });
}

export function apiError(error: unknown): NextResponse {
  if (error instanceof HttpError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof CloudNotConfiguredError) return NextResponse.json({ error: error.message }, { status: 503 });
  if (error instanceof Error && /Passkey|passkey|credential|verification|manifest|Invalid cloud|does not match|missing|exceeds/i.test(error.message)) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  console.error("Cloud API error", error);
  return NextResponse.json({ error: "Cloud request failed" }, { status: 500 });
}
