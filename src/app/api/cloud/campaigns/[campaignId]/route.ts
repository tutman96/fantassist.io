import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { isSafeCloudId } from "@/cloud/contracts";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import {
  CloudManifestConflictError,
  deleteUserCloudCampaign,
  getUserCloudCampaignManifest,
  saveUserCloudCampaignManifest,
} from "@/cloud/server/campaigns";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, HttpError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ campaignId: string }> }) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId } = await context.params;
    if (!isSafeCloudId(campaignId)) throw new HttpError(400, "Invalid campaign id");
    const manifest = await getUserCloudCampaignManifest(createVercelBlobStore(), userId, campaignId);
    if (!manifest) throw new HttpError(404, "Campaign is not stored in the cloud");
    return NextResponse.json({ manifest });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ campaignId: string }> }) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId } = await context.params;
    if (!isSafeCloudId(campaignId)) throw new HttpError(400, "Invalid campaign id");
    const body = await request.json() as {
      readonly manifest?: unknown;
      readonly expectedUpdatedAt?: unknown;
    };
    if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== null && typeof body.expectedUpdatedAt !== "string") {
      throw new HttpError(400, "expectedUpdatedAt must be a string or null");
    }
    const manifest = await saveUserCloudCampaignManifest(
      createVercelBlobStore(),
      userId,
      campaignId,
      body.manifest,
      body.expectedUpdatedAt === undefined
        ? undefined
        : { expectedUpdatedAt: body.expectedUpdatedAt }
    );
    return NextResponse.json({ manifest });
  } catch (error) {
    if (error instanceof CloudManifestConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return apiError(error);
  }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ campaignId: string }> }) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const { campaignId } = await context.params;
    if (!isSafeCloudId(campaignId)) throw new HttpError(400, "Invalid campaign id");
    await deleteUserCloudCampaign(createVercelBlobStore(), userId, campaignId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
