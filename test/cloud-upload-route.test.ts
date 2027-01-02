import assert from "node:assert/strict";
import test from "node:test";

import { NextRequest } from "next/server";

import { POST } from "../src/app/api/cloud/upload/route";
import { campaignAssetKey, campaignAssetPath } from "../src/cloud/contracts";
import { createSessionToken, SESSION_COOKIE } from "../src/cloud/server/auth";

const AUTH_SECRET = "upload-route-test-secret";
const USER_ID = "user_upload_test";

function request(body: unknown, options?: { readonly userId?: string; readonly raw?: string }): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (options?.userId) {
    headers.set("cookie", `${SESSION_COOKIE}=${createSessionToken(options.userId, AUTH_SECRET)}`);
  }
  return new NextRequest("https://app.fantassist.test/api/cloud/upload", {
    method: "POST",
    headers,
    body: options?.raw ?? JSON.stringify(body),
  });
}

function presignedEvent(pathname: string, clientPayload: string | null) {
  return {
    type: "blob.generate-presigned-url" as const,
    payload: { pathname, clientPayload, multipart: false },
  };
}

async function withUploadEnv<T>(run: () => Promise<T>): Promise<T> {
  const keys = ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN", "BLOB_WEBHOOK_PUBLIC_KEY", "FANTASSIST_AUTH_SECRET"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.BLOB_STORE_ID = "store_upload_route_test";
  delete process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_WEBHOOK_PUBLIC_KEY = "test-webhook-public-key";
  process.env.FANTASSIST_AUTH_SECRET = AUTH_SECRET;
  try {
    return await run();
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("cloud upload route accepts only presigned URL requests", async () => {
  await withUploadEnv(async () => {
    const response = await POST(request({ type: "blob.upload-completed", payload: { blob: {}, tokenPayload: null } }, { userId: USER_ID }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Unsupported blob upload event" });

    const malformed = await POST(request(null, { userId: USER_ID, raw: "not json" }));
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: "Invalid blob upload request" });
  });
});

test("cloud upload route requires a cloud session", async () => {
  await withUploadEnv(async () => {
    const response = await POST(request(presignedEvent("fantassist/test", JSON.stringify({ campaignId: "campaign-1", assetId: "asset-1" }))));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Sign in with a passkey to use cloud sync" });
  });
});

test("cloud upload route validates the campaign, asset, and expected path before issuing a token", async () => {
  await withUploadEnv(async () => {
    const invalidCampaign = await POST(request(presignedEvent("fantassist/test", JSON.stringify({ campaignId: "../escape", assetId: "asset-1" })), { userId: USER_ID }));
    assert.equal(invalidCampaign.status, 400);
    assert.deepEqual(await invalidCampaign.json(), { error: "Upload campaign id is invalid" });

    const invalidAsset = await POST(request(presignedEvent("fantassist/test", JSON.stringify({ campaignId: "campaign-1", assetId: "" })), { userId: USER_ID }));
    assert.equal(invalidAsset.status, 400);
    assert.deepEqual(await invalidAsset.json(), { error: "Upload asset id is invalid" });

    const wrongPath = campaignAssetPath("another-user", "campaign-1", campaignAssetKey("asset-1"));
    const forbidden = await POST(request(presignedEvent(wrongPath, JSON.stringify({ campaignId: "campaign-1", assetId: "asset-1" })), { userId: USER_ID }));
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await forbidden.json(), { error: "Upload path is not allowed for this account" });
  });
});
