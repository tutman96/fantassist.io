import { issueSignedToken } from "@vercel/blob";
import { handleUploadPresigned } from "@vercel/blob/client";
import type { HandleUploadPresignedBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import {
  MAX_CLOUD_ASSET_BYTES,
  campaignAssetKey,
  campaignAssetPath,
  isSafeCloudId,
} from "@/cloud/contracts";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

const ALLOWED_CONTENT_TYPES = ["image/*", "video/*", "application/octet-stream"];
const UPLOAD_URL_TTL_MS = 60 * 60 * 1000;

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    let body: HandleUploadPresignedBody;
    try {
      body = await request.json() as HandleUploadPresignedBody;
    } catch {
      throw new HttpError(400, "Invalid blob upload request");
    }
    if (body.type !== "blob.generate-presigned-url") {
      throw new HttpError(400, "Unsupported blob upload event");
    }
    const userId = requireSessionUserId(request);
    const result = await handleUploadPresigned({
      request,
      body,
      getSignedToken: async (pathname, clientPayload) => {
        if (!clientPayload) throw new HttpError(400, "Upload payload is required");
        let payload: { readonly campaignId?: unknown; readonly assetId?: unknown };
        try {
          payload = JSON.parse(clientPayload) as { readonly campaignId?: unknown; readonly assetId?: unknown };
        } catch {
          throw new HttpError(400, "Upload payload is invalid");
        }
        if (typeof payload.campaignId !== "string" || !isSafeCloudId(payload.campaignId)) {
          throw new HttpError(400, "Upload campaign id is invalid");
        }
        if (typeof payload.assetId !== "string" || !payload.assetId) {
          throw new HttpError(400, "Upload asset id is invalid");
        }
        const expected = campaignAssetPath(userId, payload.campaignId, campaignAssetKey(payload.assetId));
        if (pathname !== expected) throw new HttpError(403, "Upload path is not allowed for this account");
        const validUntil = Date.now() + UPLOAD_URL_TTL_MS;
        const token = await issueSignedToken({
          pathname,
          operations: ["put"],
          allowedContentTypes: ALLOWED_CONTENT_TYPES,
          maximumSizeInBytes: MAX_CLOUD_ASSET_BYTES,
          validUntil,
        });
        return {
          token,
          urlOptions: {
            allowedContentTypes: ALLOWED_CONTENT_TYPES,
            maximumSizeInBytes: MAX_CLOUD_ASSET_BYTES,
            addRandomSuffix: false,
            allowOverwrite: true,
            validUntil,
          },
        };
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
