import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { listUserCloudCampaigns } from "@/cloud/server/campaigns";
import { requireCloudConfiguration } from "@/cloud/server/config";
import { apiError, requireSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    requireCloudConfiguration();
    const userId = requireSessionUserId(request);
    const campaigns = await listUserCloudCampaigns(createVercelBlobStore(), userId);
    return NextResponse.json({ campaigns });
  } catch (error) {
    return apiError(error);
  }
}
