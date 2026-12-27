import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";

import {
  CHALLENGE_COOKIE,
  completePasskeyRegistration,
  createSessionToken,
  verifyChallengeToken,
} from "@/cloud/server/auth";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireAuthSecret, requireCloudConfiguration } from "@/cloud/server/config";
import {
  apiError,
  clearChallengeCookie,
  HttpError,
  requestOrigin,
  requestRpID,
  setSessionCookie,
} from "@/cloud/server/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const { response } = await request.json() as { readonly response?: RegistrationResponseJSON };
    if (!response) throw new HttpError(400, "Passkey registration response is required");
    const challengeToken = request.cookies.get(CHALLENGE_COOKIE)?.value;
    const secret = requireAuthSecret();
    const challenge = challengeToken ? verifyChallengeToken(challengeToken, secret) : null;
    if (!challenge || challenge.purpose !== "register") {
      throw new HttpError(400, "Passkey registration challenge is missing or expired. Try again.");
    }
    requireCloudConfiguration();
    const user = await completePasskeyRegistration(createVercelBlobStore(), {
      userId: challenge.userId,
      displayName: challenge.displayName,
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: requestOrigin(request),
      expectedRPID: requestRpID(request),
    });
    const result = NextResponse.json({ user });
    clearChallengeCookie(result, request);
    setSessionCookie(result, request, createSessionToken(user.id, secret));
    return result;
  } catch (error) {
    return apiError(error);
  }
}
