import {
  MAX_CLOUD_SCENE_BYTES,
  campaignPrefix,
  campaignManifestPath,
  campaignScenePath,
  manifestBlobPathnames,
  parseCloudCampaignManifest,
  sceneIdFromKey,
  summarizeCloudManifest,
  userCampaignsPrefix,
  type CloudCampaignManifest,
  type CloudCampaignSummary,
} from "../contracts";
import { decodeV1Scene, encodeV1Scene } from "../../persistence/v1/scene-codec";
import { preserveStrippedGeometryMetadata } from "../../persistence/v1/scene-metadata";
import type { CloudBlobStore } from "./blob-store";

export class CloudManifestConflictError extends Error {
  constructor() {
    super("The campaign changed in the cloud while syncing. Retry the sync.");
    this.name = "CloudManifestConflictError";
  }
}

export async function listUserCloudCampaigns(
  store: CloudBlobStore,
  userId: string
): Promise<readonly CloudCampaignSummary[]> {
  const blobs = await store.list(userCampaignsPrefix(userId));
  const manifests = blobs
    .filter((blob) => blob.pathname.endsWith("/manifest.json"))
    .map((blob) => blob.pathname);
  const summaries = await Promise.all(manifests.map(async (pathname): Promise<CloudCampaignSummary | null> => {
    const raw = await store.getJson<unknown>(pathname);
    if (!raw) return null;
    try {
      return summarizeCloudManifest(parseCloudCampaignManifest(raw));
    } catch {
      return null;
    }
  }));
  return summaries.filter((summary): summary is CloudCampaignSummary => summary !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getUserCloudCampaignManifest(
  store: CloudBlobStore,
  userId: string,
  campaignId: string
): Promise<CloudCampaignManifest | null> {
  const raw = await store.getJson<unknown>(campaignManifestPath(userId, campaignId));
  return raw ? parseCloudCampaignManifest(raw, campaignId) : null;
}

export async function saveUserCloudCampaignManifest(
  store: CloudBlobStore,
  userId: string,
  campaignId: string,
  input: unknown,
  options?: { readonly expectedUpdatedAt?: string | null; readonly verifyBlobPaths?: boolean }
): Promise<CloudCampaignManifest> {
  const manifest = parseCloudCampaignManifest(input, campaignId);
  if (options?.expectedUpdatedAt !== undefined) {
    const currentRaw = await store.getJson<unknown>(campaignManifestPath(userId, campaignId));
    let currentUpdatedAt: string | null = null;
    if (currentRaw) {
      try {
        currentUpdatedAt = parseCloudCampaignManifest(currentRaw, campaignId).updatedAt;
      } catch {
        currentUpdatedAt = null;
      }
    }
    if (currentUpdatedAt !== options.expectedUpdatedAt) throw new CloudManifestConflictError();
  }
  let stale: string[] = [];
  if (options?.verifyBlobPaths !== false) {
    const keep = manifestBlobPathnames(userId, manifest);
    const existing = await store.list(campaignPrefix(userId, campaignId));
    const existingByName = new Set(existing.map((blob) => blob.pathname));
    for (const pathname of keep) {
      if (pathname === campaignManifestPath(userId, campaignId)) continue;
      if (!existingByName.has(pathname)) {
        throw new Error(`Uploaded cloud object '${pathname}' is missing`);
      }
    }
    stale = existing
      .map((blob) => blob.pathname)
      .filter((pathname) => !keep.has(pathname));
  }
  await store.putJson(campaignManifestPath(userId, campaignId), manifest);
  if (stale.length > 0) await store.delete(stale);
  return manifest;
}

export async function deleteUserCloudCampaign(
  store: CloudBlobStore,
  userId: string,
  campaignId: string
): Promise<void> {
  const blobs = await store.list(campaignPrefix(userId, campaignId));
  if (blobs.length > 0) await store.delete(blobs.map((blob) => blob.pathname));
}

export async function putUserCloudScene(
  store: CloudBlobStore,
  userId: string,
  campaignId: string,
  sceneKey: string,
  bytes: Uint8Array,
  options?: { readonly preserveStrippedMetadata?: boolean }
): Promise<void> {
  const sceneId = sceneIdFromKey(campaignId, sceneKey);
  if (bytes.byteLength > MAX_CLOUD_SCENE_BYTES) throw new Error("Scene exceeds the cloud size limit");
  const pathname = campaignScenePath(userId, campaignId, sceneId);
  let bytesToStore = bytes;
  if (options?.preserveStrippedMetadata !== false) {
    try {
      const existing = await store.getBytes(pathname);
      if (existing) {
        const previous = decodeV1Scene(existing.bytes);
        const incoming = decodeV1Scene(bytes);
        const merged = preserveStrippedGeometryMetadata(previous, incoming);
        if (merged !== incoming) bytesToStore = encodeV1Scene(merged);
      }
    } catch {
      // Preserve best-effort compatibility; malformed/legacy scenes can still be overwritten normally.
    }
  }
  await store.putBytes(pathname, bytesToStore, "application/octet-stream");
}

export async function getUserCloudScene(
  store: CloudBlobStore,
  userId: string,
  campaignId: string,
  sceneKey: string
): Promise<Uint8Array | null> {
  const sceneId = sceneIdFromKey(campaignId, sceneKey);
  const result = await store.getBytes(campaignScenePath(userId, campaignId, sceneId));
  return result?.bytes ?? null;
}
