import { randomBytes, randomUUID } from "node:crypto";

import { issueSignedToken, presignUrl } from "@vercel/blob";

import {
  campaignAssetKey,
  campaignAssetPath,
  MAX_CLOUD_ASSET_BYTES,
  mcpUploadPath,
} from "../contracts";
import type { CloudBlobStore } from "./blob-store";
import { blobAccess } from "./config";
import {
  addCloudSceneAssetFromUpload,
  decodeToolImageBytes,
  loadCloudScene,
  type CloudSceneState,
} from "./scene-editing";

const UPLOAD_TTL_MS = 15 * 60 * 1000;
const MAX_UPLOAD_BYTES = Math.min(MAX_CLOUD_ASSET_BYTES, 50 * 1024 * 1024);

interface StoredUploadRecord {
  readonly userId: string;
  readonly campaignId: string;
  readonly sceneKey: string;
  readonly assetId: string;
  readonly pathname: string;
  readonly name?: string;
  readonly mediaType?: string;
  readonly createdAt: string;
  readonly expiresAt: number;
}

export async function prepareCloudSceneAssetUpload(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly name?: string;
  readonly mediaType?: string;
}): Promise<Record<string, unknown>> {
  const loaded = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const campaignId = loaded.manifest.campaign.id;
  const assetId = `${campaignId}/${randomUUID()}`;
  const assetKey = campaignAssetKey(assetId);
  const pathname = campaignAssetPath(input.userId, campaignId, assetKey);
  const mediaType = input.mediaType?.trim().toLowerCase();
  if (mediaType && !mediaType.startsWith("image/") && mediaType !== "application/octet-stream") {
    throw new Error("mediaType must be an image media type");
  }
  const allowedContentTypes = ["image/*", "application/octet-stream"];
  const validUntil = Date.now() + UPLOAD_TTL_MS;
  const signed = await issueSignedToken({
    pathname,
    operations: ["put"],
    allowedContentTypes,
    maximumSizeInBytes: MAX_UPLOAD_BYTES,
    validUntil,
  });
  const { presignedUrl } = await presignUrl(signed, {
    operation: "put",
    pathname,
    access: blobAccess(),
    allowedContentTypes,
    maximumSizeInBytes: MAX_UPLOAD_BYTES,
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 60,
    validUntil,
  });
  const uploadId = randomBytes(18).toString("base64url");
  const record: StoredUploadRecord = {
    userId: input.userId,
    campaignId,
    sceneKey: input.sceneKey,
    assetId,
    pathname,
    ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    ...(mediaType ? { mediaType } : {}),
    createdAt: new Date().toISOString(),
    expiresAt: validUntil,
  };
  await input.store.putBytes(
    mcpUploadPath(input.userId, uploadId),
    new TextEncoder().encode(JSON.stringify(record)),
    "application/json",
    { ttlDays: 1 }
  );
  return {
    uploadId,
    sceneKey: input.sceneKey,
    assetId,
    uploadUrl: presignedUrl,
    method: "PUT",
    headers: {
      "content-type": mediaType && mediaType.startsWith("image/") ? mediaType : "image/png",
    },
    maximumSizeInBytes: MAX_UPLOAD_BYTES,
    expiresAt: new Date(validUntil).toISOString(),
    instructions: [
      "HTTP PUT the raw image bytes directly to uploadUrl with the headers above (no multipart wrapper).",
      "Then call complete_scene_asset_upload with this uploadId and scene placement fields.",
      "Direct upload bypasses the 3 MB base64/JSON request limit and is recommended for large high-resolution battlemaps.",
    ].join(" "),
  };
}

export async function completeCloudSceneAssetUpload(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly uploadId: string;
  readonly sceneKey?: string;
  readonly name?: string;
  readonly layerId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly assetId: string;
  readonly layerId: string;
  readonly transform: NonNullable<Awaited<ReturnType<typeof addCloudSceneAssetFromUpload>>["transform"]>;
}> {
  const recordPath = mcpUploadPath(input.userId, input.uploadId);
  const record = await input.store.getJson<StoredUploadRecord>(recordPath);
  if (!record || record.userId !== input.userId) {
    throw new Error("Unknown or expired uploadId; start again with prepare_scene_asset_upload");
  }
  if (Date.now() > record.expiresAt) {
    await input.store.delete([recordPath]).catch(() => undefined);
    throw new Error("The upload session expired; start again with prepare_scene_asset_upload");
  }
  if (input.sceneKey && input.sceneKey !== record.sceneKey) {
    throw new Error("sceneKey does not match the upload session");
  }
  const blob = await input.store.getBytes(record.pathname);
  if (!blob) {
    throw new Error("No uploaded image was found at the presigned URL. PUT the image bytes to uploadUrl first, then retry complete_scene_asset_upload.");
  }
  let image;
  try {
    image = await decodeToolImageBytes(blob.bytes, record.mediaType ?? blob.contentType);
  } catch (error) {
    await input.store.delete([record.pathname]).catch(() => undefined);
    throw error;
  }
  const result = await addCloudSceneAssetFromUpload({
    store: input.store,
    userId: input.userId,
    sceneKey: record.sceneKey,
    assetId: record.assetId,
    image,
    name: input.name ?? record.name,
    layerId: input.layerId,
    x: input.x,
    y: input.y,
    width: input.width,
    height: input.height,
    rotation: input.rotation,
  });
  await input.store.delete([recordPath]).catch(() => undefined);
  return result;
}
