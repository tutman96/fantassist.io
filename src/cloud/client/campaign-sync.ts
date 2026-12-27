import { decodeV1Scene, encodeV1Scene } from "@/persistence/v1/scene-codec";
import type { V1Repositories } from "@/persistence/v1/repositories";
import type { V1Campaign, V1SceneRecord } from "@/persistence/v1/types";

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
  putManifest(campaignId: string, manifest: CloudCampaignManifest): Promise<void>;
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
}

export interface PullSceneResult {
  readonly campaignId: string;
  readonly sceneKey: string;
  readonly sceneDownloaded: boolean;
  readonly assetsDownloaded: number;
  readonly updatedAt: string;
}

export async function syncCampaignToCloud(input: {
  readonly repositories: V1Repositories;
  readonly campaign: V1Campaign;
  readonly transport: CloudCampaignTransport;
  readonly now?: () => Date;
}): Promise<CloudCampaignManifest> {
  const { repositories, campaign, transport } = input;
  const existing = await transport.fetchManifest(campaign.id);
  const existingScenes = new Map((existing?.scenes ?? []).map((scene) => [scene.key, scene]));
  const existingAssets = new Map((existing?.assets ?? []).map((asset) => [asset.id, asset]));
  const records = await repositories.listScenes(campaign.id);
  const assetIds = collectAssetIds(records);
  const assetFiles = new Map<string, File>();
  await Promise.all(assetIds.map(async (assetId) => {
    const file = await repositories.getAsset(assetId);
    if (!file) throw new Error(`Campaign '${campaign.name}' is missing referenced asset '${assetId}'`);
    assetFiles.set(assetId, file);
  }));

  const scenes: CloudSceneEntry[] = [];
  for (const record of records) {
    const bytes = encodeV1Scene(record.scene);
    const existingScene = existingScenes.get(record.key);
    if (existingScene && existingScene.version > record.scene.version) {
      throw new Error(
        `Scene '${existingScene.name}' has newer cloud changes (version ${existingScene.version}) than local version ${record.scene.version}. Pull the cloud changes before syncing.`
      );
    }
    if (!existingScene || existingScene.version !== record.scene.version || existingScene.size !== bytes.byteLength) {
      await transport.putScene(campaign.id, record.key, bytes);
    }
    const metadata = await repositories.getSceneMetadata(record.key);
    scenes.push(metadata?.assetVisibility && Object.keys(metadata.assetVisibility).length > 0
      ? {
          key: record.key,
          name: record.scene.name,
          version: record.scene.version,
          size: bytes.byteLength,
          assetVisibility: metadata.assetVisibility,
        }
      : {
          key: record.key,
          name: record.scene.name,
          version: record.scene.version,
          size: bytes.byteLength,
        });
  }

  const assets: CloudAssetEntry[] = [];
  for (const assetId of assetIds) {
    const file = assetFiles.get(assetId)!;
    const contentType = file.type || "application/octet-stream";
    const existingAsset = existingAssets.get(assetId);
    if (!existingAsset || existingAsset.size !== file.size || existingAsset.contentType !== contentType) {
      await transport.uploadAsset(campaign.id, assetId, file);
    }
    assets.push({
      id: assetId,
      key: campaignAssetKey(assetId),
      contentType,
      size: file.size,
      ...(file.name.trim() ? { name: file.name.trim() } : {}),
    });
  }

  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaign.id, name: campaign.name },
    updatedAt: (input.now ?? (() => new Date()))().toISOString(),
    scenes,
    assets,
  };
  await transport.putManifest(campaign.id, manifest);
  return manifest;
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

  return {
    campaignId,
    campaignCreated,
    scenesUpdated,
    assetsDownloaded,
    updatedAt: manifest.updatedAt,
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

function collectAssetIds(records: readonly V1SceneRecord[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    for (const layer of record.scene.layers) {
      for (const assetId of Object.keys(layer.assetLayer?.assets ?? {})) {
        if (seen.has(assetId)) continue;
        seen.add(assetId);
        ids.push(assetId);
      }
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
