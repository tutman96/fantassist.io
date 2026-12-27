import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError } from "@/cloud/server/http";
import { OAuthError, parseOAuthError, registerOAuthClient } from "@/cloud/server/oauth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const body = await request.json() as unknown;
    const result = await registerOAuthClient(createVercelBlobStore(), body);
    return NextResponse.json(result, {
      status: 201,
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof OAuthError) return oauthErrorResponse(error);
    if (error instanceof SyntaxError) return oauthErrorResponse(new OAuthError("invalid_client_metadata", "Request body must be valid JSON"));
    if (error instanceof Error && error.name === "CloudNotConfiguredError") return apiError(error);
    return oauthErrorResponse(parseOAuthError(error));
  }
}

function oauthErrorResponse(error: OAuthError) {
  return NextResponse.json({
    error: error.error,
    error_description: error.message,
  }, {
    status: error.status,
    headers: { "cache-control": "no-store" },
  });
}
