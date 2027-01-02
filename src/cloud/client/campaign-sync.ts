import { decodeV1Scene, encodeV1Scene } from "@/persistence/v1/scene-codec";
import type { V1Repositories } from "@/persistence/v1/repositories";
import type { V1Campaign, V1Scene, V1SceneRecord } from "@/persistence/v1/types";

import {
  CLOUD_MANIFEST_SCHEMA,
  campaignAssetKey,
  type CloudAssetEntry,
  type CloudCampaignManifest,
  type CloudSceneEntry,
} from "../contracts";

export interface CloudCampaignTransport {
  fetchManifest(campaignId: string): Promise<CloudCampaignManifest | null>;
  putScene(campaignId: string, sceneKey: string, bytes: Uint8Array): Promise<void>;
  putManifest(
    campaignId: string,
    manifest: CloudCampaignManifest,
    options?: { readonly expectedUpdatedAt?: string | null }
  ): Promise<void>;
  deleteCampaign(campaignId: string): Promise<void>;
  uploadAsset(campaignId: string, assetId: string, file: File): Promise<void>;
  fetchScene(campaignId: string, sceneKey: string): Promise<Uint8Array>;
  fetchAsset(campaignId: string, assetKey: string): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }>;
}

export interface PullCampaignResult {
  readonly campaignId: string;
  readonly campaignCreated: boolean;
  readonly scenesUpdated: number;
  readonly assetsDownloaded: number;
  readonly updatedAt: string;
  readonly sceneKeys: readonly string[];
  readonly assetIds: readonly string[];
}

export interface PullSceneResult {
  readonly campaignId: string;
  readonly sceneKey: string;
  readonly sceneDownloaded: boolean;
  readonly assetsDownloaded: number;
  readonly updatedAt: string;
}

export interface SyncCampaignToCloudResult {
  readonly manifest: CloudCampaignManifest;
  readonly pulledRemoteChanges: boolean;
}

export async function syncCampaignToCloud(input: {
  readonly repositories: V1Repositories;
  readonly campaign: V1Campaign;
  readonly transport: CloudCampaignTransport;
  readonly now?: () => Date;
  readonly knownSceneKeys?: readonly string[];
  readonly knownAssetIds?: readonly string[];
}): Promise<SyncCampaignToCloudResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await syncCampaignToCloudAttempt(input);
    } catch (error) {
      if (!isManifestConflictError(error) || attempt === 2) throw error;
    }
  }
  throw new Error("Unable to sync the campaign because it kept changing in the cloud");
}

function isManifestConflictError(error: unknown): boolean {
  return error instanceof Error && error.name === "CloudManifestConflictError";
}

async function syncCampaignToCloudAttempt(input: {
  readonly repositories: V1Repositories;
  readonly campaign: V1Campaign;
  readonly transport: CloudCampaignTransport;
  readonly now?: () => Date;
  readonly knownSceneKeys?: readonly string[];
  readonly knownAssetIds?: readonly string[];
}): Promise<SyncCampaignToCloudResult> {
  const { repositories, campaign, transport } = input;
  const existing = await transport.fetchManifest(campaign.id);
  const existingScenes = new Map((existing?.scenes ?? []).map((scene) => [scene.key, scene]));
  const existingAssets = new Map((existing?.assets ?? []).map((asset) => [asset.id, asset]));
  const knownSceneKeys = input.knownSceneKeys ? new Set(input.knownSceneKeys) : null;
  const knownAssetIds = input.knownAssetIds ? new Set(input.knownAssetIds) : null;
  const remoteSceneKeys = existing ? new Set(existing.scenes.map((scene) => scene.key)) : null;
  const records = await repositories.listScenes(campaign.id);
  const sceneDocuments = new Map<string, V1Scene>();
  const manifestScenes: CloudSceneEntry[] = [];
  const scenesToPush = new Map<string, Uint8Array>();
  let pulledRemoteChanges = false;

  for (const record of records) {
    if (remoteSceneKeys && !remoteSceneKeys.has(record.key) && knownSceneKeys?.has(record.key)) {
      // A scene present in the last synced baseline but absent remotely was deleted in the
      // cloud (for example through MCP). Do not resurrect it.
      await repositories.deleteScene(record.key);
      pulledRemoteChanges = true;
      continue;
    }
    const existingScene = existingScenes.get(record.key);
    if (existingScene && existingScene.version > record.scene.version) {
      const remoteBytes = await transport.fetchScene(campaign.id, record.key);
      const remoteScene = decodeV1Scene(remoteBytes);
      if (remoteScene.id !== record.key) throw new Error(`Cloud scene '${record.key}' is internally inconsistent`);
      if (remoteScene.version > record.scene.version) {
        const saved = await repositories.putRestoredScene({ key: record.key, campaignId: campaign.id, scene: remoteScene });
        if (saved) pulledRemoteChanges = true;
        if (existingScene.assetVisibility) {
          await repositories.putSceneMetadata(record.key, { assetVisibility: existingScene.assetVisibility });
        }
        sceneDocuments.set(record.key, remoteScene);
        manifestScenes.push(sceneEntryFor(remoteScene, remoteBytes.byteLength, existingScene.assetVisibility));
        continue;
      }
    }
    const bytes = encodeV1Scene(record.scene);
    sceneDocuments.set(record.key, record.scene);
    if (!existingScene || existingScene.version !== record.scene.version || existingScene.size !== bytes.byteLength) {
      scenesToPush.set(record.key, bytes);
    }
    const metadata = await repositories.getSceneMetadata(record.key);
    const assetVisibility = metadata?.assetVisibility && Object.keys(metadata.assetVisibility).length > 0
      ? metadata.assetVisibility
      : undefined;
    manifestScenes.push(sceneEntryFor(record.scene, bytes.byteLength, assetVisibility));
  }

  for (const existingScene of existing?.scenes ?? []) {
    if (sceneDocuments.has(existingScene.key)) continue;
    // A remote scene missing locally is a local deletion only when it was part of the last
    // known synced baseline. Otherwise it was created remotely (for example by MCP) and
    // must be preserved and downloaded instead of deleted.
    if (knownSceneKeys?.has(existingScene.key)) continue;
    const remoteBytes = await transport.fetchScene(campaign.id, existingScene.key);
    const remoteScene = decodeV1Scene(remoteBytes);
    if (remoteScene.id !== existingScene.key) throw new Error(`Cloud scene '${existingScene.key}' is internally inconsistent`);
    const saved = await repositories.putRestoredScene({ key: existingScene.key, campaignId: campaign.id, scene: remoteScene });
    if (saved) pulledRemoteChanges = true;
    if (existingScene.assetVisibility) {
      await repositories.putSceneMetadata(existingScene.key, { assetVisibility: existingScene.assetVisibility });
    }
    sceneDocuments.set(existingScene.key, remoteScene);
    manifestScenes.push(sceneEntryFor(remoteScene, remoteBytes.byteLength, existingScene.assetVisibility));
  }

  const assetIds = new Set<string>();
  for (const scene of sceneDocuments.values()) {
    for (const assetId of collectSceneAssetIds(scene)) assetIds.add(assetId);
  }
  for (const existingAsset of existing?.assets ?? []) {
    if (assetIds.has(existingAsset.id)) continue;
    if (knownAssetIds?.has(existingAsset.id)) continue;
    assetIds.add(existingAsset.id);
  }

  const manifestAssets: CloudAssetEntry[] = [];
  const assetFiles = new Map<string, File>();
  const assetIdsToUpload: string[] = [];
  for (const assetId of assetIds) {
    const localFile = await repositories.getAsset(assetId);
    const existingAsset = existingAssets.get(assetId);
    if (localFile) {
      const contentType = localFile.type || "application/octet-stream";
      assetFiles.set(assetId, localFile);
      if (!existingAsset || existingAsset.size !== localFile.size || existingAsset.contentType !== contentType) {
        assetIdsToUpload.push(assetId);
      }
      manifestAssets.push({
        id: assetId,
        key: campaignAssetKey(assetId),
        contentType,
        size: localFile.size,
        ...(localFile.name.trim() ? { name: localFile.name.trim() } : {}),
      });
      continue;
    }
    if (!existingAsset) {
      throw new Error(`Campaign '${campaign.name}' is missing referenced asset '${assetId}'`);
    }
    const downloaded = await transport.fetchAsset(campaign.id, existingAsset.key);
    const file = new File(
      [Uint8Array.from(downloaded.bytes)],
      cloudAssetFileName(assetId, downloaded.contentType, existingAsset.name),
      { type: downloaded.contentType }
    );
    await repositories.putAsset(assetId, file);
    pulledRemoteChanges = true;
    manifestAssets.push(existingAsset);
  }

  for (const [sceneKey, bytes] of scenesToPush) {
    await transport.putScene(campaign.id, sceneKey, bytes);
  }
  for (const assetId of assetIdsToUpload) {
    await transport.uploadAsset(campaign.id, assetId, assetFiles.get(assetId)!);
  }

  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaign.id, name: campaign.name },
    updatedAt: (input.now ?? (() => new Date()))().toISOString(),
    scenes: manifestScenes,
    assets: manifestAssets,
  };
  await transport.putManifest(campaign.id, manifest, {
    expectedUpdatedAt: existing?.updatedAt ?? null,
  });
  return { manifest, pulledRemoteChanges };
}

function sceneEntryFor(
  scene: V1Scene,
  size: number,
  assetVisibility: Readonly<Record<string, boolean>> | undefined
): CloudSceneEntry {
  return assetVisibility && Object.keys(assetVisibility).length > 0
    ? {
        key: scene.id,
        name: scene.name,
        version: scene.version,
        size,
        assetVisibility,
      }
    : {
        key: scene.id,
        name: scene.name,
        version: scene.version,
        size,
      };
}

export async function deleteCampaignFromCloud(
  transport: CloudCampaignTransport,
  campaignId: string
): Promise<void> {
  await transport.deleteCampaign(campaignId);
}

export async function pullCampaignFromCloud(input: {
  readonly repositories: V1Repositories;
  readonly campaignId: string;
  readonly transport: CloudCampaignTransport;
  readonly activeSceneKey?: string | null;
  readonly knownSceneKeys?: readonly string[];
}): Promise<PullCampaignResult> {
  const { repositories, campaignId, transport, activeSceneKey } = input;
  const manifest = await transport.fetchManifest(campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud yet");

  const existingCampaign = (await repositories.listCampaigns()).find((campaign) => campaign.id === campaignId);
  const campaignCreated = !existingCampaign;
  if (!existingCampaign || existingCampaign.name !== manifest.campaign.name) {
    await repositories.putCampaign({ id: campaignId, name: manifest.campaign.name });
  }

  let assetsDownloaded = 0;
  for (const asset of manifest.assets) {
    if (await repositories.getAsset(asset.id)) continue;
    const downloaded = await transport.fetchAsset(campaignId, asset.key);
    const file = new File(
      [Uint8Array.from(downloaded.bytes)],
      cloudAssetFileName(asset.id, downloaded.contentType, asset.name),
      { type: downloaded.contentType }
    );
    await repositories.putAsset(asset.id, file);
    assetsDownloaded += 1;
  }

  const localRecords = new Map((await repositories.listScenes(campaignId)).map((record) => [record.key, record]));
  let scenesUpdated = 0;
  for (const scene of manifest.scenes) {
    if (scene.key === activeSceneKey) continue;
    const local = localRecords.get(scene.key);
    if (local && local.scene.version >= scene.version) continue;
    const bytes = await transport.fetchScene(campaignId, scene.key);
    const decoded = decodeV1Scene(bytes);
    if (decoded.id !== scene.key) throw new Error(`Cloud scene '${scene.key}' is internally inconsistent`);
    if (local && decoded.version <= local.scene.version) continue;
    const saved = await repositories.putRestoredScene({
      key: scene.key,
      campaignId,
      scene: decoded,
    });
    if (saved) scenesUpdated += 1;
    if (scene.assetVisibility) {
      await repositories.putSceneMetadata(scene.key, { assetVisibility: scene.assetVisibility });
    }
  }

  if (input.knownSceneKeys) {
    const remoteKeys = new Set(manifest.scenes.map((scene) => scene.key));
    const knownKeys = new Set(input.knownSceneKeys);
    for (const key of localRecords.keys()) {
      if (remoteKeys.has(key) || !knownKeys.has(key)) continue;
      await repositories.deleteScene(key);
      scenesUpdated += 1;
    }
  }

  return {
    campaignId,
    campaignCreated,
    scenesUpdated,
    assetsDownloaded,
    updatedAt: manifest.updatedAt,
    sceneKeys: manifest.scenes.map((scene) => scene.key),
    assetIds: manifest.assets.map((asset) => asset.id),
  };
}

export async function pullSceneFromCloud(input: {
  readonly repositories: V1Repositories;
  readonly campaignId: string;
  readonly sceneKey: string;
  readonly transport: CloudCampaignTransport;
}): Promise<PullSceneResult> {
  const { repositories, campaignId, sceneKey, transport } = input;
  const manifest = await transport.fetchManifest(campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud yet");
  const sceneEntry = manifest.scenes.find((scene) => scene.key === sceneKey);
  if (!sceneEntry) throw new Error("This scene is not stored in the cloud");

  const existingCampaign = (await repositories.listCampaigns()).find((campaign) => campaign.id === campaignId);
  if (!existingCampaign || existingCampaign.name !== manifest.campaign.name) {
    await repositories.putCampaign({ id: campaignId, name: manifest.campaign.name });
  }

  const localRecord = await repositories.loadScene(sceneKey);
  let scene = localRecord?.scene ?? null;
  let sceneDownloaded = false;
  if (!localRecord || localRecord.scene.version < sceneEntry.version) {
    const bytes = await transport.fetchScene(campaignId, sceneKey);
    const decoded = decodeV1Scene(bytes);
    if (decoded.id !== sceneKey) throw new Error(`Cloud scene '${sceneKey}' is internally inconsistent`);
    const saved = await repositories.putRestoredScene({ key: sceneKey, campaignId, scene: decoded });
    if (saved) sceneDownloaded = true;
    scene = decoded;
    if (sceneEntry.assetVisibility) {
      await repositories.putSceneMetadata(sceneKey, { assetVisibility: sceneEntry.assetVisibility });
    }
  } else if (sceneEntry.assetVisibility) {
    const metadata = await repositories.getSceneMetadata(sceneKey);
    if (!metadata) await repositories.putSceneMetadata(sceneKey, { assetVisibility: sceneEntry.assetVisibility });
  }

  let assetsDownloaded = 0;
  const assetsToRestore = scene ? collectSceneAssetIds(scene) : [];
  const manifestAssets = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  for (const assetId of assetsToRestore) {
    if (await repositories.getAsset(assetId)) continue;
    const assetEntry = manifestAssets.get(assetId);
    if (!assetEntry) throw new Error(`Cloud scene '${sceneEntry.name}' is missing referenced asset '${assetId}'`);
    const downloaded = await transport.fetchAsset(campaignId, assetEntry.key);
    const file = new File(
      [Uint8Array.from(downloaded.bytes)],
      cloudAssetFileName(assetId, downloaded.contentType, assetEntry.name),
      { type: downloaded.contentType }
    );
    await repositories.putAsset(assetId, file);
    assetsDownloaded += 1;
  }

  return {
    campaignId,
    sceneKey,
    sceneDownloaded,
    assetsDownloaded,
    updatedAt: manifest.updatedAt,
  };
}

function collectSceneAssetIds(scene: V1SceneRecord["scene"]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const layer of scene.layers) {
    for (const assetId of Object.keys(layer.assetLayer?.assets ?? {})) {
      if (seen.has(assetId)) continue;
      seen.add(assetId);
      ids.push(assetId);
    }
  }
  return ids;
}

function cloudAssetFileName(id: string, contentType: string, name?: string): string {
  const rawBase = name?.trim() || id.split("/").at(-1) || "asset";
  const base = rawBase.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "asset";
  if (/\.[a-z0-9]{1,8}$/i.test(base)) return base;
  const extension = contentType.split("/", 2)[1]?.split(/[;+]/, 1)[0]?.replace("jpeg", "jpg");
  return extension ? `${base}.${extension}` : base;
}
