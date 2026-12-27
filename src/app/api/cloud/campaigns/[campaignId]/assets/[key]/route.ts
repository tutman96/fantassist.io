import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { campaignAssetPath, isCredentialFileName, isSafeCloudId } from "@/cloud/contracts";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ campaignId: string; key: string }> }
) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId, key } = await context.params;
    if (!isSafeCloudId(campaignId)) throw new HttpError(400, "Invalid campaign id");
    if (!isCredentialFileName(key)) throw new HttpError(400, "Invalid asset key");
    const result = await createVercelBlobStore().getBytes(campaignAssetPath(userId, campaignId, key));
    if (!result) throw new HttpError(404, "Asset is not stored in the cloud");
    return new NextResponse(Buffer.from(result.bytes), {
      headers: {
        "content-type": result.contentType,
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    return apiError(error);
  }
}
