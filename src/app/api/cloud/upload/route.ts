import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { handleUpload } from "@vercel/blob/client";
import type { HandleUploadBody } from "@vercel/blob/client";

import {
  MAX_CLOUD_ASSET_BYTES,
  campaignAssetKey,
  campaignAssetPath,
  isSafeCloudId,
} from "@/cloud/contracts";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const body = await request.json() as HandleUploadBody;
    if (body.type !== "blob.generate-client-token") {
      throw new HttpError(400, "Unsupported blob upload event");
    }
    const userId = requireSessionUserId(request);
    const result = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!clientPayload) throw new HttpError(400, "Upload payload is required");
        const payload = JSON.parse(clientPayload) as { readonly campaignId?: unknown; readonly assetId?: unknown };
        if (typeof payload.campaignId !== "string" || !isSafeCloudId(payload.campaignId)) {
          throw new HttpError(400, "Upload campaign id is invalid");
        }
        if (typeof payload.assetId !== "string" || !payload.assetId) {
          throw new HttpError(400, "Upload asset id is invalid");
        }
        const expected = campaignAssetPath(userId, payload.campaignId, campaignAssetKey(payload.assetId));
        if (pathname !== expected) throw new HttpError(403, "Upload path is not allowed for this account");
        return {
          allowedContentTypes: ["image/*", "video/*", "application/octet-stream"],
          maximumSizeInBytes: MAX_CLOUD_ASSET_BYTES,
          addRandomSuffix: false,
          allowOverwrite: true,
          tokenPayload: JSON.stringify({ userId, campaignId: payload.campaignId, assetId: payload.assetId }),
        };
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error);
  }
}
