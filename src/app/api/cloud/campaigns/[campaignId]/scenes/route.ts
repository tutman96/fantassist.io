import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { MAX_CLOUD_SCENE_BYTES, isSafeCloudId, sceneIdFromKey } from "@/cloud/contracts";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { getUserCloudScene, putUserCloudScene } from "@/cloud/server/campaigns";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ campaignId: string }> }) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId } = await context.params;
    const sceneKey = readSceneKey(request, campaignId);
    void sceneIdFromKey(campaignId, sceneKey);
    const bytes = await getUserCloudScene(createVercelBlobStore(), userId, campaignId, sceneKey);
    if (!bytes) throw new HttpError(404, "Scene is not stored in the cloud");
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ campaignId: string }> }) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId } = await context.params;
    const sceneKey = readSceneKey(request, campaignId);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_CLOUD_SCENE_BYTES) throw new HttpError(413, "Scene exceeds the cloud size limit");
    await putUserCloudScene(createVercelBlobStore(), userId, campaignId, sceneKey, bytes);
    return NextResponse.json({ ok: true, size: bytes.byteLength });
  } catch (error) {
    return apiError(error);
  }
}

function readSceneKey(request: NextRequest, campaignId: string): string {
  if (!isSafeCloudId(campaignId)) throw new HttpError(400, "Invalid campaign id");
  const sceneKey = request.nextUrl.searchParams.get("key");
  if (!sceneKey) throw new HttpError(400, "Scene key is required");
  try {
    sceneIdFromKey(campaignId, sceneKey);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid scene key");
  }
  return sceneKey;
}
