import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { beginPasskeyRegistration, createChallengeToken } from "@/cloud/server/auth";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireAuthSecret, requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, requestRpID, setChallengeCookie } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const store = createVercelBlobStore();
    const { options, userId } = await beginPasskeyRegistration(store, {
      rpID: requestRpID(request),
    });
    const response = NextResponse.json(options);
    setChallengeCookie(response, request, createChallengeToken(
      { purpose: "register", userId, challenge: options.challenge },
      requireAuthSecret()
    ));
    return response;
  } catch (error) {
    return apiError(error);
  }
}
