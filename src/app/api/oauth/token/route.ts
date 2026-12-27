import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, requestOrigin } from "@/cloud/server/http";
import {
  authenticateOAuthClient,
  exchangeAuthorizationCode,
  OAuthError,
  parseOAuthError,
  refreshOAuthTokens,
} from "@/cloud/server/oauth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const params = await readOAuthParams(request);
    const store = createVercelBlobStore();
    const client = await authenticateOAuthClient(store, {
      authorizationHeader: request.headers.get("authorization"),
      clientId: params.client_id,
      clientSecret: params.client_secret,
    });
    const grantType = params.grant_type;
    const tokens = grantType === "authorization_code"
      ? await exchangeAuthorizationCode(store, {
        client,
        code: params.code ?? "",
        redirectUri: params.redirect_uri ?? "",
        codeVerifier: params.code_verifier ?? "",
        resource: params.resource,
      }, requestOrigin(request))
      : grantType === "refresh_token"
        ? await refreshOAuthTokens(store, {
          client,
          refreshToken: params.refresh_token ?? "",
          resource: params.resource,
        }, requestOrigin(request))
        : (() => { throw new OAuthError("unsupported_grant_type", "Only authorization_code and refresh_token grants are supported"); })();
    return NextResponse.json(tokens, {
      headers: {
        "cache-control": "no-store",
        pragma: "no-cache",
      },
    });
  } catch (error) {
    if (error instanceof OAuthError) return oauthErrorResponse(error);
    if (error instanceof Error && error.name === "CloudNotConfiguredError") return apiError(error);
    return oauthErrorResponse(parseOAuthError(error));
  }
}

async function readOAuthParams(request: NextRequest): Promise<Record<string, string>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = await request.json() as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body ?? {}).map(([key, value]) => [key, typeof value === "string" ? value : String(value ?? "")]));
  }
  const raw = await request.text();
  return Object.fromEntries(new URLSearchParams(raw));
}

function oauthErrorResponse(error: OAuthError) {
  return NextResponse.json({
    error: error.error,
    error_description: error.message,
  }, {
    status: error.status,
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
    },
  });
}
