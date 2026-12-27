import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { beginPasskeyLogin, createChallengeToken } from "@/cloud/server/auth";
import { requireAuthSecret, requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, requestRpID, setChallengeCookie } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const options = await beginPasskeyLogin(requestRpID(request));
    const response = NextResponse.json(options);
    setChallengeCookie(response, request, createChallengeToken(
      { purpose: "login", challenge: options.challenge },
      requireAuthSecret()
    ));
    return response;
  } catch (error) {
    return apiError(error);
  }
}
