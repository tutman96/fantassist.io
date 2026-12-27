import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId, requestOrigin } from "@/cloud/server/http";
import {
  authorizationRedirectUrl,
  createAuthorizationCode,
  OAuthError,
  validateAuthorizationRequest,
} from "@/cloud/server/oauth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const body = await request.json() as {
      readonly params?: Record<string, unknown>;
      readonly decision?: unknown;
    };
    if (!body.params || typeof body.params !== "object" || Array.isArray(body.params)) {
      throw new OAuthError("invalid_request", "Authorization request parameters are required");
    }
    if (body.decision !== "approve" && body.decision !== "deny") {
      throw new OAuthError("invalid_request", "decision must be approve or deny");
    }
    const params: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(body.params)) {
      if (typeof value === "string") params[key] = value;
    }
    const store = createVercelBlobStore();
    const origin = requestOrigin(request);
    const authorizationRequest = await validateAuthorizationRequest(store, params, origin);
    const redirectUrl = body.decision === "approve"
      ? authorizationRedirectUrl(
        authorizationRequest,
        origin,
        { code: await createAuthorizationCode(store, authorizationRequest, userId) }
      )
      : authorizationRedirectUrl(authorizationRequest, origin, {
        error: "access_denied",
        errorDescription: "The user denied access",
      });
    return NextResponse.json({ redirectUrl }, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof OAuthError) {
      return NextResponse.json({
        error: error.error,
        error_description: error.message,
      }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    if (error instanceof HttpError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof Error && error.name === "CloudNotConfiguredError") return apiError(error);
    return apiError(error);
  }
}
