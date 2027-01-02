import { uploadPresigned } from "@vercel/blob/client";

import { campaignAssetKey, campaignAssetPath } from "../contracts";

const MULTIPART_THRESHOLD_BYTES = 4 * 1024 * 1024;

export function clientBlobAccess(): "public" | "private" {
  return process.env.NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS === "public" ? "public" : "private";
}

export async function uploadCloudAsset(input: {
  readonly userId: string;
  readonly campaignId: string;
  readonly assetId: string;
  readonly file: File;
}): Promise<void> {
  const pathname = campaignAssetPath(input.userId, input.campaignId, campaignAssetKey(input.assetId));
  await uploadPresigned(pathname, input.file, {
    access: clientBlobAccess(),
    handleUploadUrl: "/api/cloud/upload",
    clientPayload: JSON.stringify({ campaignId: input.campaignId, assetId: input.assetId }),
    multipart: input.file.size > MULTIPART_THRESHOLD_BYTES,
    contentType: input.file.type || "application/octet-stream",
  });
}
