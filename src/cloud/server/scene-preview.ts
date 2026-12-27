import { createHash } from "node:crypto";

import sharp from "sharp";

import {
  campaignAssetPath,
  campaignPreviewPath,
  isSafeCloudId,
  parseCloudPreviewResolution,
  sceneIdFromKey,
} from "../contracts";
import { renderHeadlessScene } from "@/renderer/headless/headless-scene";
import { createDawnNodeAdapter } from "@/renderer/headless/dawn-adapter";
import { browserSceneShaders } from "@/renderer/vgpu/browser-shaders";
import { createFallbackImageUpload } from "@/renderer/image-texture";
import type { MediaTextureUpload } from "@/renderer/image-texture";
import { applyAssetVisibilityMetadata, projectV1Scene } from "@/persistence/v1/scene-adapter";
import { decodeV1Scene } from "@/persistence/v1/scene-codec";
import type { CloudBlobStore } from "./blob-store";
import { getUserCloudCampaignManifest, getUserCloudScene } from "./campaigns";
import { DEFAULT_DISPLAY } from "@/engine/table-camera";

export interface ScenePreviewResult {
  readonly png: Uint8Array;
  readonly sceneKey: string;
  readonly sceneName: string;
  readonly campaignId: string;
  readonly campaignName: string;
  readonly resolution: ReturnType<typeof parseCloudPreviewResolution>;
  readonly showGrid: boolean;
}

export async function renderCloudScenePreview(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly resolution?: string;
  readonly showGrid?: boolean;
  readonly adapter?: "auto" | "hardware" | "software";
}): Promise<ScenePreviewResult> {
  const { store, userId, sceneKey } = input;
  const resolution = parseCloudPreviewResolution(input.resolution);
  const slash = sceneKey.indexOf("/");
  if (slash <= 0) throw new Error("sceneKey must use the campaignId/sceneId format");
  const campaignId = sceneKey.slice(0, slash);
  if (!isSafeCloudId(campaignId)) throw new Error("sceneKey contains an invalid campaign id");
  sceneIdFromKey(campaignId, sceneKey);

  const manifest = await getUserCloudCampaignManifest(store, userId, campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud");
  const sceneEntry = manifest.scenes.find((scene) => scene.key === sceneKey);
  if (!sceneEntry) throw new Error("This scene is not stored in the cloud");
  const sceneBytes = await getUserCloudScene(store, userId, campaignId, sceneKey);
  if (!sceneBytes) throw new Error("This scene is not stored in the cloud");
  const sceneId = sceneIdFromKey(campaignId, sceneKey);

  const scene = decodeV1Scene(sceneBytes);
  if (scene.id !== sceneKey) throw new Error("Cloud scene is internally inconsistent");
  const document = applyAssetVisibilityMetadata(
    projectV1Scene(scene),
    sceneEntry.assetVisibility
  );
  const showGrid = input.showGrid ?? document.table.displayGrid;
  const cacheKey = createHash("sha256").update(JSON.stringify({
    renderer: "mcp-scene-preview-v1",
    scene: sceneEntry,
    assets: manifest.assets,
    resolution: resolution.label,
    showGrid,
  })).digest("hex");
  const cachePath = campaignPreviewPath(userId, campaignId, sceneId, cacheKey);
  const cached = await store.getBytes(cachePath);
  if (cached) {
    return {
      png: cached.bytes,
      sceneKey,
      sceneName: sceneEntry.name,
      campaignId,
      campaignName: manifest.campaign.name,
      resolution,
      showGrid,
    };
  }

  const manifestAssets = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  const uploads: MediaTextureUpload[] = [];
  const maxAssetDimension = Math.min(3840, Math.max(resolution.width, resolution.height));
  for (const asset of document.assets) {
    const entry = manifestAssets.get(asset.id);
    if (!entry || asset.type !== "image") {
      uploads.push(createFallbackImageUpload());
      continue;
    }
    const bytes = await store.getBytes(campaignAssetPath(userId, campaignId, entry.key));
    if (!bytes) {
      uploads.push(createFallbackImageUpload());
      continue;
    }
    uploads.push(await createImageUpload(bytes.bytes, bytes.contentType, maxAssetDimension) ?? createFallbackImageUpload());
  }

  const rendered = await renderHeadlessScene({
    adapter: createDawnNodeAdapter(),
    display: { resolutionPx: { width: resolution.width, height: resolution.height }, diagonalInches: DEFAULT_DISPLAY.diagonalInches },
    profile: "output",
    scene: document,
    shaders: browserSceneShaders,
    showGrid,
    size: [resolution.width, resolution.height],
    time: 0,
    uploads,
  });
  const png = await sharp(Buffer.from(rendered.pixels), {
    raw: { width: resolution.width, height: resolution.height, channels: 4 },
  }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  const pngBytes = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
  await store.putBytes(cachePath, pngBytes, "image/png", { ttlDays: 30 });

  return {
    png: pngBytes,
    sceneKey,
    sceneName: sceneEntry.name,
    campaignId,
    campaignName: manifest.campaign.name,
    resolution,
    showGrid,
  };
}

async function createImageUpload(bytes: Uint8Array, _contentType: string, maxDimension: number): Promise<MediaTextureUpload | null> {
  try {
    const { data, info } = await sharp(Buffer.from(bytes), { failOn: "none" })
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width < 1 || info.height < 1 || info.channels !== 4) return null;
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const width = info.width;
    const height = info.height;
    return {
      width,
      height,
      upload(gpu, texture) {
        gpu.gpu.queue.writeTexture(
          { texture: texture.gpu },
          pixels,
          { bytesPerRow: width * 4, rowsPerImage: height },
          [width, height, 1]
        );
      },
      dispose() {},
    };
  } catch {
    return null;
  }
}
