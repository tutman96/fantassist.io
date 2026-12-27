import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import type { CloudSessionResponse } from "@/cloud/contracts";
import { getStoredUser } from "@/cloud/server/auth";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { CloudNotConfiguredError, isCloudConfigured } from "@/cloud/server/config";
import { apiError, optionalSessionUserId } from "@/cloud/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  if (!isCloudConfigured()) {
    return NextResponse.json({
      user: null,
      cloudConfigured: false,
      message: new CloudNotConfiguredError().message,
    } satisfies CloudSessionResponse);
  }
  const userId = optionalSessionUserId(request);
  if (!userId) {
    return NextResponse.json({ user: null, cloudConfigured: true } satisfies CloudSessionResponse);
  }
  try {
    const user = await getStoredUser(createVercelBlobStore(), userId);
    return NextResponse.json({
      user: user ? { id: user.id, displayName: user.displayName } : null,
      cloudConfigured: true,
    } satisfies CloudSessionResponse);
  } catch (error) {
    return apiError(error);
  }
}
