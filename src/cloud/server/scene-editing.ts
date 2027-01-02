import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import sharp, { type Metadata } from "sharp";

import {
  campaignAssetKey,
  campaignAssetPath,
  campaignScenePath,
  isSafeCloudId,
  sceneIdFromKey,
  type CloudAssetEntry,
  type CloudCampaignManifest,
  type CloudSceneEntry,
} from "../contracts";
import { markerPaletteColor } from "../../engine/scene-document";
import type { ObstructionKind, SceneEnvironment } from "../../engine/scene-document";
import { revealExplored } from "../../engine/live-play-vision";
import { DEFAULT_DISPLAY, getTableBounds } from "../../engine/table-camera";
import { createBlankV1SceneRecord } from "../../persistence/v1/scene-lifecycle";
import { decodeV1Scene, encodeV1Scene } from "../../persistence/v1/scene-codec";
import { projectLivePlayState, persistLivePlayState } from "../../persistence/v1/scene-live-play";
import { projectSceneEnvironment } from "../../persistence/v1/scene-environment";
import { projectObstructionKind } from "../../persistence/v1/scene-obstruction";
import { projectV1Scene } from "../../persistence/v1/scene-adapter";
import type {
  V1Asset,
  V1AssetLayer,
  V1Effect,
  V1FogLayer,
  V1Marker,
  V1Polygon,
  V1Scene,
} from "../../persistence/v1/types";
import type { CloudBlobStore } from "./blob-store";
import {
  getUserCloudCampaignManifest,
  getUserCloudScene,
  putUserCloudScene,
  saveUserCloudCampaignManifest,
} from "./campaigns";

export const MAX_TOOL_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_TOOL_BASE64_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

export interface DecodedToolImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly width: number;
  readonly height: number;
}

export interface CloudSceneState {
  readonly campaignId: string;
  readonly campaignName: string;
  readonly sceneKey: string;
  readonly sceneName: string;
  readonly version: number;
  readonly table: {
    readonly offset: { readonly x: number; readonly y: number };
    readonly scale: number;
    readonly rotation: number;
    readonly displayGrid: boolean;
    readonly gridUnitFeet: 5;
    readonly bounds: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
      readonly width: number;
      readonly height: number;
    };
  };
  readonly environment: SceneEnvironment;
  readonly livePlay: {
    readonly active: boolean;
    readonly visionRadius: number;
    readonly visionRadiusFeet: number;
    readonly explored: {
      readonly originX: number;
      readonly originY: number;
      readonly columns: number;
      readonly rows: number;
      readonly revealedCells: number;
    } | null;
  };
  readonly layers: readonly CloudSceneLayerState[];
  readonly assets: readonly {
    readonly id: string;
    readonly name: string;
    readonly layerId: string;
    readonly layerName: string;
    readonly type: "image" | "video";
    readonly visible: boolean;
    readonly intrinsicSize: { readonly width: number; readonly height: number } | null;
    readonly transform: V1Asset["transform"] | null;
    readonly pixelsPerGrid: { readonly x: number; readonly y: number } | null;
    readonly calibration: V1Asset["calibration"] | null;
    readonly volume: V1Asset["volume"] | null;
  }[];
}

export interface CloudPolygonState {
  readonly index: number;
  readonly id: string | null;
  readonly name: string | null;
  readonly layerId: string;
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly visibleOnTable: boolean;
  readonly obstructionKind?: ObstructionKind;
  readonly open?: boolean;
}

export interface CloudMarkerState {
  readonly index: number;
  readonly id: string;
  readonly name: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly color: { readonly r: number; readonly g: number; readonly b: number };
  readonly visionEnabled: boolean;
}

export interface CloudLightState {
  readonly index: number;
  readonly id: string | null;
  readonly name: string | null;
  readonly layerId: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly brightLightDistance: number;
  readonly dimLightDistance: number;
  readonly brightRadiusFeet: number;
  readonly dimRadiusFeet: number;
  readonly color: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
}

interface CloudEffectStateBase {
  readonly layerId: string;
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly seed: number;
  readonly color: { readonly r: number; readonly g: number; readonly b: number };
  readonly opacity: number;
}

export type CloudEffectState =
  | (CloudEffectStateBase & { readonly kind: "rain"; readonly density: number; readonly speed: number; readonly dropSize: number })
  | (CloudEffectStateBase & { readonly kind: "embers"; readonly density: number; readonly speed: number; readonly particleSize: number })
  | (CloudEffectStateBase & { readonly kind: "fireflies"; readonly density: number; readonly speed: number; readonly particleSize: number })
  | (CloudEffectStateBase & { readonly kind: "cloud"; readonly coverage: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "acid-pool"; readonly bubbles: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "lava-pool"; readonly crust: number; readonly speed: number; readonly scale: number; readonly turbulence: number; readonly minTemperature: number; readonly maxTemperature: number })
  | (CloudEffectStateBase & { readonly kind: "ice-field"; readonly frost: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "creeping-vines"; readonly growth: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "underwater-caustics"; readonly intensity: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "heat-shimmer"; readonly intensity: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "rgb-shift"; readonly intensity: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "arc-lightning"; readonly width: number; readonly intensity: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "spider-webs"; readonly coverage: number; readonly speed: number; readonly scale: number; readonly turbulence: number })
  | (CloudEffectStateBase & { readonly kind: "vortex"; readonly swirl: number; readonly speed: number; readonly eyeSize: number; readonly clockwise: boolean; readonly turbulence: number })
  | { readonly layerId: string; readonly id: string; readonly name: string; readonly visible: boolean; readonly seed: number; readonly color: { readonly r: number; readonly g: number; readonly b: number }; readonly opacity: number; readonly kind: "portal"; readonly position: { readonly x: number; readonly y: number }; readonly radius: number; readonly swirl: number; readonly rim: number; readonly speed: number; readonly turbulence: number }
  | (CloudEffectStateBase & { readonly kind: "wall-of-fire"; readonly width: number; readonly intensity: number; readonly speed: number; readonly turbulence: number });

export type CloudSceneLayerState =
  | {
      readonly index: number;
      readonly id: string;
      readonly name: string;
      readonly type: "assets";
      readonly visible: boolean;
      readonly assetIds: readonly string[];
    }
  | {
      readonly index: number;
      readonly id: string;
      readonly name: string;
      readonly type: "fog";
      readonly visible: boolean;
      readonly fogPolygons: readonly CloudPolygonState[];
      readonly fogClearPolygons: readonly CloudPolygonState[];
      readonly walls: readonly CloudPolygonState[];
      readonly lights: readonly CloudLightState[];
    }
  | {
      readonly index: number;
      readonly id: string;
      readonly name: string;
      readonly type: "effects";
      readonly visible: boolean;
      readonly effects: readonly CloudEffectState[];
    }
  | {
      readonly index: number;
      readonly id: string;
      readonly name: string;
      readonly type: "markers";
      readonly visible: boolean;
      readonly markers: readonly CloudMarkerState[];
    };

export async function resolveToolImage(input: {
  readonly imageBase64?: string;
  readonly imageUrl?: string;
  readonly mediaType?: string;
}): Promise<DecodedToolImage> {
  if (Boolean(input.imageBase64) === Boolean(input.imageUrl)) {
    throw new Error("Provide exactly one of imageBase64 or imageUrl");
  }
  let bytes: Uint8Array;
  let inputMediaType = input.mediaType?.trim().toLowerCase();
  if (input.imageBase64) {
    const dataUrl = /^data:([^;,]+)?(?:;base64)?,([\s\S]*)$/.exec(input.imageBase64.trim());
    const encoded = dataUrl ? dataUrl[2]! : input.imageBase64.trim();
    if (dataUrl?.[1]) inputMediaType ??= dataUrl[1].trim().toLowerCase();
    bytes = new Uint8Array(Buffer.from(encoded.replace(/\s+/g, ""), "base64"));
  } else {
    bytes = await fetchImageUrl(input.imageUrl!.trim());
  }
  if (bytes.byteLength === 0) throw new Error("The image is empty");
  if (input.imageBase64 && bytes.byteLength > MAX_TOOL_BASE64_IMAGE_BYTES) {
    throw new Error(`Base64 images must be ${Math.floor(MAX_TOOL_BASE64_IMAGE_BYTES / 1024 / 1024)} MB or smaller; use imageUrl for larger images`);
  }
  if (bytes.byteLength > MAX_TOOL_IMAGE_BYTES) {
    throw new Error(`Image is too large; the maximum size is ${Math.floor(MAX_TOOL_IMAGE_BYTES / 1024 / 1024)} MB`);
  }
  return decodeToolImageBytes(bytes, inputMediaType);
}

export async function decodeToolImageBytes(bytes: Uint8Array, mediaType?: string): Promise<DecodedToolImage> {
  if (bytes.byteLength === 0) throw new Error("The image is empty");
  if (bytes.byteLength > MAX_TOOL_IMAGE_BYTES) {
    throw new Error(`Image is too large; the maximum size is ${Math.floor(MAX_TOOL_IMAGE_BYTES / 1024 / 1024)} MB`);
  }
  let metadata: Metadata;
  try {
    metadata = await sharp(Buffer.from(bytes), { failOn: "none" }).metadata();
  } catch {
    throw new Error("The provided data is not a readable image");
  }
  const format = metadata.format ? IMAGE_MEDIA_TYPES[metadata.format] : undefined;
  if (!format) {
    throw new Error("Unsupported image format; use PNG, JPEG, WebP, GIF, or AVIF");
  }
  const width = metadata.orientation && metadata.orientation >= 5 ? metadata.height : metadata.width;
  const height = metadata.orientation && metadata.orientation >= 5 ? metadata.width : metadata.height;
  if (!width || !height || width < 1 || height < 1) throw new Error("The image has invalid dimensions");
  const declared = mediaType?.split(";", 1)[0]?.trim().toLowerCase();
  if (declared && declared !== "application/octet-stream" && !declared.startsWith("image/")) {
    throw new Error("mediaType must be an image media type");
  }
  return { bytes, contentType: format, width, height };
}

export async function getCloudSceneState(
  store: CloudBlobStore,
  userId: string,
  sceneKey: string
): Promise<CloudSceneState> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  return buildCloudSceneState(manifest, sceneEntry, scene);
}

export function buildCloudSceneState(
  manifest: CloudCampaignManifest,
  sceneEntry: CloudSceneEntry,
  scene: V1Scene
): CloudSceneState {
  const visibility = sceneEntry.assetVisibility ?? {};
  const manifestAssets = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  const table = scene.table;
  const tableBounds = getTableBounds({
    originGrid: table?.offset,
    scale: table?.scale,
    displayGrid: table?.displayGrid ?? false,
  }, DEFAULT_DISPLAY);
  // Return display order matching the editor sidebar: topmost layer first, and within each
  // asset layer the last V1 map entry (which renders on top) comes first.
  const layers: CloudSceneLayerState[] = scene.layers
    .map((layer, index) => ({ layer, index }))
    .reverse()
    .map(({ layer, index }) => {
      if (layer.assetLayer) {
        return {
          index,
          id: layer.assetLayer.id,
          name: layer.assetLayer.name,
          type: "assets" as const,
          visible: layer.assetLayer.visible,
          assetIds: Object.keys(layer.assetLayer.assets).reverse(),
        };
      }
      if (layer.fogLayer) {
        return fogLayerState(layer.fogLayer, index);
      }
      if (layer.markerLayer) {
        return markerLayerState(layer.markerLayer, index);
      }
      return {
        index,
        id: layer.effectsLayer?.id ?? `layer-${index}`,
        name: layer.effectsLayer?.name ?? "Effects",
        type: "effects" as const,
        visible: layer.effectsLayer?.visible ?? true,
        effects: [...(layer.effectsLayer?.effects ?? [])].reverse().flatMap((effect) => {
          const projected = effectState(effect, layer.effectsLayer?.id ?? `layer-${index}`);
          return projected ? [projected] : [];
        }),
      };
    });
  const assets = [...scene.layers].reverse().flatMap((layer) => {
    const assetLayer = layer.assetLayer;
    if (!assetLayer) return [];
    return Object.values(assetLayer.assets).reverse().map((asset) => ({
      id: asset.id,
      name: manifestAssets.get(asset.id)?.name ?? asset.id.split("/").at(-1) ?? "Asset",
      layerId: assetLayer.id,
      layerName: assetLayer.name,
      type: asset.type === 1 ? "video" as const : "image" as const,
      visible: visibility[asset.id] ?? true,
      intrinsicSize: asset.size ?? null,
      transform: asset.transform ?? null,
      pixelsPerGrid: asset.size && asset.transform
        ? {
            x: Math.round((asset.size.width / asset.transform.width) * 100) / 100,
            y: Math.round((asset.size.height / asset.transform.height) * 100) / 100,
          }
        : null,
      calibration: asset.calibration ?? null,
      volume: asset.volume ?? null,
    }));
  });
  const livePlay = projectLivePlayState(scene.livePlay);
  const explored = livePlay.explored;
  return {
    campaignId: manifest.campaign.id,
    campaignName: manifest.campaign.name,
    sceneKey: sceneEntry.key,
    sceneName: sceneEntry.name,
    version: scene.version,
    livePlay: {
      active: livePlay.active,
      visionRadius: livePlay.visionRadius,
      visionRadiusFeet: roundFeet(livePlay.visionRadius),
      explored: explored
        ? {
            originX: explored.originX,
            originY: explored.originY,
            columns: explored.columns,
            rows: explored.rows,
            revealedCells: explored.cells.reduce((count, value) => count + (value === 255 ? 1 : 0), 0),
          }
        : null,
    },
    table: {
      offset: { x: table?.offset?.x ?? 0, y: table?.offset?.y ?? 0 },
      scale: table?.scale ?? 1,
      rotation: table?.rotation ?? 0,
      displayGrid: table?.displayGrid ?? false,
      gridUnitFeet: 5,
      bounds: {
        left: tableBounds.left,
        top: tableBounds.top,
        right: tableBounds.right,
        bottom: tableBounds.bottom,
        width: tableBounds.width,
        height: tableBounds.height,
      },
    },
    environment: projectSceneEnvironment(scene.environment),
    layers,
    assets,
  };
}

function markerLayerState(layer: NonNullable<V1Scene["layers"][number]["markerLayer"]>, index: number): CloudSceneLayerState {
  return {
    index,
    id: layer.id,
    name: layer.name,
    type: "markers",
    visible: layer.visible,
    markers: layer.markers.map((marker, markerIndex) => markerState(marker, layer.id, markerIndex)),
  };
}

function markerState(marker: V1Marker, layerId: string, index: number): CloudMarkerState {
  return {
    index,
    id: marker.id ?? `marker-${index + 1}`,
    name: marker.name ?? `Player ${index + 1}`,
    position: { x: marker.position?.x ?? 0, y: marker.position?.y ?? 0 },
    color: marker.color ? { r: marker.color.r, g: marker.color.g, b: marker.color.b } : markerPaletteColor(index),
    visionEnabled: marker.visionEnabled !== false,
  };
}

function fogLayerState(layer: V1FogLayer, index: number): CloudSceneLayerState {
  const polygonState = (polygons: readonly V1Polygon[], wall = false): CloudPolygonState[] =>
    polygons.map((polygon, polygonIndex) => ({
      index: polygonIndex,
      id: polygon.id ?? null,
      name: polygon.name ?? null,
      layerId: layer.id,
      vertices: polygon.verticies.map((vertex) => ({ x: vertex.x, y: vertex.y })),
      visibleOnTable: polygon.visibleOnTable,
      ...(wall ? {
        obstructionKind: projectObstructionKind(polygon.obstructionKind),
        open: polygon.open === true,
      } : {}),
    }));
  return {
    index,
    id: layer.id,
    name: layer.name,
    type: "fog",
    visible: layer.visible,
    fogPolygons: polygonState(layer.fogPolygons),
    fogClearPolygons: polygonState(layer.fogClearPolygons),
    walls: polygonState(layer.obstructionPolygons, true),
    lights: layer.lightSources.map((light, lightIndex) => {
      const bright = light.brightLightDistance;
      const dim = light.dimLightDistance;
      return {
        index: lightIndex,
        id: light.id ?? null,
        name: light.name ?? null,
        layerId: layer.id,
        position: { x: light.position?.x ?? 0, y: light.position?.y ?? 0 },
        brightLightDistance: bright,
        dimLightDistance: dim,
        brightRadiusFeet: roundFeet(bright),
        dimRadiusFeet: roundFeet(dim),
        color: {
          r: light.color?.r ?? 255,
          g: light.color?.g ?? 255,
          b: light.color?.b ?? 255,
          a: light.color?.a ?? 255,
        },
      };
    }),
  };
}

function effectState(effect: V1Effect, layerId: string): CloudEffectState | null {
  const base = effect.rain ?? effect.embers ?? effect.fireflies ?? effect.cloud ?? effect.acidPool ?? effect.lavaPool ?? effect.iceField ?? effect.creepingVines ?? effect.underwaterCaustics ?? effect.heatShimmer ?? effect.rgbShift ?? effect.arcLightning ?? effect.spiderWebs ?? effect.vortex ?? effect.portal ?? effect.wallOfFire;
  if (!base) return null;
  const baseCommon = {
    layerId,
    id: base.id,
    name: base.name,
    visible: base.visible,
    seed: base.seed,
    color: {
      r: base.color?.r ?? 255,
      g: base.color?.g ?? 255,
      b: base.color?.b ?? 255,
    },
    opacity: base.opacity,
  };
  if (effect.portal) {
    return {
      ...baseCommon,
      kind: "portal",
      position: { x: effect.portal.position.x, y: effect.portal.position.y },
      radius: effect.portal.radius,
      swirl: effect.portal.swirl,
      rim: effect.portal.rim,
      speed: effect.portal.speed,
      turbulence: effect.portal.turbulence,
    };
  }
  const polygonBase = effect.rain ?? effect.embers ?? effect.fireflies ?? effect.cloud ?? effect.acidPool ?? effect.lavaPool ?? effect.iceField ?? effect.creepingVines ?? effect.underwaterCaustics ?? effect.heatShimmer ?? effect.rgbShift ?? effect.arcLightning ?? effect.spiderWebs ?? effect.vortex ?? effect.wallOfFire;
  if (!polygonBase) return null;
  const common = {
    ...baseCommon,
    vertices: polygonBase.vertices.map((vertex) => ({ x: vertex.x, y: vertex.y })),
  };
  if (effect.rain) {
    return { ...common, kind: "rain", density: effect.rain.density, speed: effect.rain.speed, dropSize: effect.rain.dropSize };
  }
  if (effect.embers) {
    return { ...common, kind: "embers", density: effect.embers.density, speed: effect.embers.speed, particleSize: effect.embers.particleSize };
  }
  if (effect.fireflies) {
    return { ...common, kind: "fireflies", density: effect.fireflies.density, speed: effect.fireflies.speed, particleSize: effect.fireflies.particleSize };
  }
  if (effect.cloud) {
    return {
      ...common,
      kind: "cloud",
      coverage: effect.cloud.coverage,
      speed: effect.cloud.speed,
      scale: effect.cloud.scale,
      turbulence: effect.cloud.turbulence,
    };
  }
  if (effect.acidPool) {
    return {
      ...common,
      kind: "acid-pool",
      bubbles: effect.acidPool.bubbles,
      speed: effect.acidPool.speed,
      scale: effect.acidPool.scale,
      turbulence: effect.acidPool.turbulence,
    };
  }
  if (effect.lavaPool) {
    return {
      ...common,
      kind: "lava-pool",
      crust: effect.lavaPool.crust,
      speed: effect.lavaPool.speed,
      scale: effect.lavaPool.scale,
      turbulence: effect.lavaPool.turbulence,
      minTemperature: effect.lavaPool.minTemperature,
      maxTemperature: effect.lavaPool.maxTemperature,
    };
  }
  if (effect.iceField) {
    return {
      ...common,
      kind: "ice-field",
      frost: effect.iceField.frost,
      speed: effect.iceField.speed,
      scale: effect.iceField.scale,
      turbulence: effect.iceField.turbulence,
    };
  }
  if (effect.creepingVines) {
    return {
      ...common,
      kind: "creeping-vines",
      growth: effect.creepingVines.growth,
      speed: effect.creepingVines.speed,
      scale: effect.creepingVines.scale,
      turbulence: effect.creepingVines.turbulence,
    };
  }
  if (effect.underwaterCaustics) {
    return {
      ...common,
      kind: "underwater-caustics",
      intensity: effect.underwaterCaustics.intensity,
      speed: effect.underwaterCaustics.speed,
      scale: effect.underwaterCaustics.scale,
      turbulence: effect.underwaterCaustics.turbulence,
    };
  }
  if (effect.heatShimmer) {
    return {
      ...common,
      kind: "heat-shimmer",
      intensity: effect.heatShimmer.intensity,
      speed: effect.heatShimmer.speed,
      scale: effect.heatShimmer.scale,
      turbulence: effect.heatShimmer.turbulence,
    };
  }
  if (effect.rgbShift) {
    return {
      ...common,
      kind: "rgb-shift",
      intensity: effect.rgbShift.intensity,
      speed: effect.rgbShift.speed,
      scale: effect.rgbShift.scale,
      turbulence: effect.rgbShift.turbulence,
    };
  }
  if (effect.arcLightning) {
    return {
      ...common,
      kind: "arc-lightning",
      width: effect.arcLightning.width,
      intensity: effect.arcLightning.intensity,
      speed: effect.arcLightning.speed,
      scale: effect.arcLightning.scale,
      turbulence: effect.arcLightning.turbulence,
    };
  }
  if (effect.spiderWebs) {
    return {
      ...common,
      kind: "spider-webs",
      coverage: effect.spiderWebs.coverage,
      speed: effect.spiderWebs.speed,
      scale: effect.spiderWebs.scale,
      turbulence: effect.spiderWebs.turbulence,
    };
  }
  if (effect.vortex) {
    return {
      ...common,
      kind: "vortex",
      swirl: effect.vortex.swirl,
      speed: effect.vortex.speed,
      eyeSize: effect.vortex.eyeSize,
      clockwise: effect.vortex.clockwise,
      turbulence: effect.vortex.turbulence,
    };
  }
  if (effect.wallOfFire) {
    return {
      ...common,
      kind: "wall-of-fire",
      width: effect.wallOfFire.width,
      intensity: effect.wallOfFire.intensity,
      speed: effect.wallOfFire.speed,
      turbulence: effect.wallOfFire.turbulence,
    };
  }
  return null;
}

function roundFeet(gridDistance: number): number {
  return Math.round(gridDistance * 5 * 10) / 10;
}

export async function createCloudScene(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly campaignId: string;
  readonly name: string;
}): Promise<CloudSceneState> {
  const { store, userId, campaignId } = input;
  if (!isSafeCloudId(campaignId)) throw new Error("Invalid campaign id");
  const name = normalizeName(input.name, "Scene");
  const manifest = await getUserCloudCampaignManifest(store, userId, campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud. Mark it for cloud sync first.");
  const record = createBlankV1SceneRecord(campaignId, name);
  const scene = record.scene;
  const sceneBytes = encodeV1Scene(scene);
  const sceneId = sceneIdFromKey(campaignId, record.key);
  await putUserCloudScene(store, userId, campaignId, record.key, sceneBytes);
  const sceneEntry: CloudSceneEntry = {
    key: record.key,
    name: scene.name,
    version: scene.version,
    size: sceneBytes.byteLength,
  };
  try {
    await saveUserCloudCampaignManifest(store, userId, campaignId, {
      ...manifest,
      updatedAt: new Date().toISOString(),
      scenes: [...manifest.scenes, sceneEntry],
    }, { expectedUpdatedAt: manifest.updatedAt });
  } catch (error) {
    await store.delete([campaignScenePath(userId, campaignId, sceneId)]);
    throw error;
  }
  return getCloudSceneState(store, userId, record.key);
}

export async function duplicateCloudScene(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly name?: string;
}): Promise<CloudSceneState> {
  const { store, userId, sceneKey } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  const campaignId = manifest.campaign.id;
  const sceneId = randomUUID();
  const newKey = `${campaignId}/${sceneId}`;
  const requestedName = input.name !== undefined
    ? normalizeName(input.name, "Scene")
    : uniqueSceneName(`${scene.name} Copy`, manifest.scenes.map((entry) => entry.name));
  const clone = decodeV1Scene(encodeV1Scene(scene));
  const nextScene: V1Scene = {
    ...clone,
    id: newKey,
    name: requestedName,
    version: 0,
  };
  const bytes = encodeV1Scene(nextScene);
  await putUserCloudScene(store, userId, campaignId, newKey, bytes);
  const sceneEntryNew: CloudSceneEntry = {
    key: newKey,
    name: requestedName,
    version: 0,
    size: bytes.byteLength,
    ...(sceneEntry.assetVisibility ? { assetVisibility: sceneEntry.assetVisibility } : {}),
  };
  try {
    await saveUserCloudCampaignManifest(store, userId, campaignId, {
      ...manifest,
      updatedAt: new Date().toISOString(),
      scenes: [...manifest.scenes, sceneEntryNew],
    }, { expectedUpdatedAt: manifest.updatedAt });
  } catch (error) {
    await store.delete([campaignScenePath(userId, campaignId, sceneId)]).catch(() => undefined);
    throw error;
  }
  return getCloudSceneState(store, userId, newKey);
}

export async function deleteCloudScene(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
}): Promise<{
  readonly deleted: true;
  readonly sceneKey: string;
  readonly campaignId: string;
  readonly sceneName: string;
}> {
  const { store, userId, sceneKey } = input;
  const { manifest, sceneEntry } = await loadCloudScene(store, userId, sceneKey);
  const campaignId = manifest.campaign.id;
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    ...manifest,
    updatedAt: new Date().toISOString(),
    scenes: manifest.scenes.filter((entry) => entry.key !== sceneKey),
  }, { expectedUpdatedAt: manifest.updatedAt });
  return {
    deleted: true,
    sceneKey,
    campaignId,
    sceneName: sceneEntry.name,
  };
}

function uniqueSceneName(base: string, existing: readonly string[]): string {
  const names = new Set(existing);
  if (!names.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} ${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
}

export async function addCloudSceneAsset(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly image: DecodedToolImage;
  readonly name?: string;
  readonly layerId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
}): Promise<{ readonly scene: CloudSceneState; readonly assetId: string; readonly layerId: string; readonly transform: NonNullable<V1Asset["transform"]> }> {
  const { store, userId, sceneKey, image } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  const campaignId = manifest.campaign.id;
  const assetId = `${campaignId}/${randomUUID()}`;
  const assetName = normalizeName(input.name ?? "Image asset", "Asset");
  const transform = resolveAssetTransform(scene, image, input);
  const asset: V1Asset = {
    id: assetId,
    type: 0,
    size: { width: image.width, height: image.height },
    transform,
  };
  const layered = insertAsset(scene, asset, input.layerId);
  const nextScene: V1Scene = { ...layered.scene, version: scene.version + 1 };
  const assetKey = campaignAssetKey(assetId);
  const assetPath = campaignAssetPath(userId, campaignId, assetKey);
  await store.putBytes(assetPath, image.bytes, image.contentType);
  const assetEntry: CloudAssetEntry = {
    id: assetId,
    key: assetKey,
    contentType: image.contentType,
    size: image.bytes.byteLength,
    name: assetName,
  };
  const nextVisibility = sceneEntry.assetVisibility
    ? { ...sceneEntry.assetVisibility, [assetId]: true }
    : undefined;
  try {
    await persistCloudSceneMutation(store, userId, manifest, nextScene, nextVisibility, [assetEntry]);
  } catch (error) {
    await store.delete([assetPath]);
    throw error;
  }
  return {
    scene: await getCloudSceneState(store, userId, sceneKey),
    assetId,
    layerId: layered.layerId,
    transform,
  };
}

export interface CloudCampaignAssetSummary {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly image: boolean;
}

export async function listCloudCampaignAssets(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly campaignId: string;
  readonly query?: string;
}): Promise<{ readonly campaignId: string; readonly campaignName: string; readonly assets: readonly CloudCampaignAssetSummary[] }> {
  if (!isSafeCloudId(input.campaignId)) throw new Error("Invalid campaign id");
  const manifest = await getUserCloudCampaignManifest(input.store, input.userId, input.campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud");
  const query = input.query?.trim().toLowerCase();
  const assets = manifest.assets
    .map((asset) => ({
      id: asset.id,
      name: asset.name ?? asset.id.split("/").at(-1) ?? "Asset",
      contentType: asset.contentType,
      size: asset.size,
      image: asset.contentType.startsWith("image/"),
    }))
    .filter((asset) => !query || asset.name.toLowerCase().includes(query) || asset.id.toLowerCase().includes(query))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { campaignId: manifest.campaign.id, campaignName: manifest.campaign.name, assets };
}

export async function addCloudSceneAssetFromLibrary(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly reuseAssetId: string;
  readonly name?: string;
  readonly layerId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
}): Promise<{ readonly scene: CloudSceneState; readonly assetId: string; readonly layerId: string; readonly transform: NonNullable<V1Asset["transform"]>; readonly reused: true }> {
  const { store, userId, sceneKey, reuseAssetId } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  const campaignId = manifest.campaign.id;
  const entry = manifest.assets.find((asset) => asset.id === reuseAssetId);
  if (!entry) throw new Error(`Unknown campaign asset '${reuseAssetId}'`);
  if (!entry.contentType.startsWith("image/")) throw new Error("Only image assets can be added to a scene with this tool");
  if (findAsset(scene, reuseAssetId)) throw new Error(`Asset '${reuseAssetId}' is already in this scene`);
  const blob = await store.getBytes(campaignAssetPath(userId, campaignId, entry.key));
  if (!blob) throw new Error("The selected campaign asset is missing from cloud storage");
  const image = await decodeToolImageBytes(blob.bytes, entry.contentType);
  const result = await addStoredCloudSceneAsset({
    store,
    userId,
    sceneKey,
    manifest,
    sceneEntry,
    scene,
    assetId: entry.id,
    image,
    name: input.name ?? entry.name ?? "Image asset",
    layerId: input.layerId,
    placement: input,
    addManifestEntry: false,
    deleteAssetOnFailure: false,
  });
  return { ...result, reused: true };
}

export async function addCloudSceneAssetFromUpload(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly assetId: string;
  readonly image: DecodedToolImage;
  readonly name?: string;
  readonly layerId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
}): Promise<{ readonly scene: CloudSceneState; readonly assetId: string; readonly layerId: string; readonly transform: NonNullable<V1Asset["transform"]> }> {
  const { store, userId, sceneKey } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  if (manifest.assets.some((asset) => asset.id === input.assetId) || findAsset(scene, input.assetId)) {
    throw new Error(`Asset '${input.assetId}' already exists`);
  }
  return addStoredCloudSceneAsset({
    store,
    userId,
    sceneKey,
    manifest,
    sceneEntry,
    scene,
    assetId: input.assetId,
    image: input.image,
    name: input.name ?? "Image asset",
    layerId: input.layerId,
    placement: input,
    addManifestEntry: true,
    deleteAssetOnFailure: true,
  });
}

async function addStoredCloudSceneAsset(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly manifest: CloudCampaignManifest;
  readonly sceneEntry: CloudSceneEntry;
  readonly scene: V1Scene;
  readonly assetId: string;
  readonly image: DecodedToolImage;
  readonly name: string;
  readonly layerId?: string;
  readonly placement: { readonly x?: number; readonly y?: number; readonly width?: number; readonly height?: number; readonly rotation?: number };
  readonly addManifestEntry: boolean;
  readonly deleteAssetOnFailure: boolean;
}): Promise<{ readonly scene: CloudSceneState; readonly assetId: string; readonly layerId: string; readonly transform: NonNullable<V1Asset["transform"]> }> {
  const { store, userId, sceneKey, manifest, sceneEntry, scene, assetId, image } = input;
  const campaignId = manifest.campaign.id;
  const assetName = normalizeName(input.name, "Asset");
  const transform = resolveAssetTransform(scene, image, input.placement);
  const asset: V1Asset = {
    id: assetId,
    type: 0,
    size: { width: image.width, height: image.height },
    transform,
  };
  const layered = insertAsset(scene, asset, input.layerId);
  const nextScene: V1Scene = { ...layered.scene, version: scene.version + 1 };
  const assetKey = campaignAssetKey(assetId);
  const assetPath = campaignAssetPath(userId, campaignId, assetKey);
  const assetEntry: CloudAssetEntry = {
    id: assetId,
    key: assetKey,
    contentType: image.contentType,
    size: image.bytes.byteLength,
    name: assetName,
  };
  const nextVisibility = sceneEntry.assetVisibility
    ? { ...sceneEntry.assetVisibility, [assetId]: true }
    : undefined;
  try {
    await persistCloudSceneMutation(
      store,
      userId,
      manifest,
      nextScene,
      nextVisibility,
      input.addManifestEntry ? [assetEntry] : []
    );
  } catch (error) {
    if (input.deleteAssetOnFailure) await store.delete([assetPath]).catch(() => undefined);
    throw error;
  }
  return {
    scene: await getCloudSceneState(store, userId, sceneKey),
    assetId,
    layerId: layered.layerId,
    transform,
  };
}

export async function updateCloudSceneAssetTransform(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly assetId: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: number;
  readonly visible?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly assetId: string;
  readonly transform: NonNullable<V1Asset["transform"]> | null;
  readonly visible: boolean;
}> {
  const { store, userId, sceneKey, assetId } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  const found = findAsset(scene, assetId);
  if (!found) throw new Error(`Unknown asset '${assetId}' in this scene`);
  if (found.asset.type !== 0 && found.asset.type !== 1) throw new Error("This asset cannot be transformed or hidden");
  const hasTransformInput = input.x !== undefined || input.y !== undefined || input.width !== undefined
    || input.height !== undefined || input.rotation !== undefined;
  if (!hasTransformInput && input.visible === undefined) {
    throw new Error("Provide at least one of x, y, width, height, rotation, or visible");
  }
  const current = found.asset.transform;
  if (hasTransformInput && !current) throw new Error("This asset has no transform to update");
  const currentVisible = sceneEntry.assetVisibility?.[assetId] ?? true;
  if (!hasTransformInput && input.visible === currentVisible) {
    return {
      scene: await getCloudSceneState(store, userId, sceneKey),
      assetId,
      transform: current ?? null,
      visible: currentVisible,
    };
  }
  const transform = hasTransformInput && current ? {
    x: readFinite(input.x, current.x, "x"),
    y: readFinite(input.y, current.y, "y"),
    width: readPositive(input.width, current.width, "width"),
    height: readPositive(input.height, current.height, "height"),
    rotation: readFinite(input.rotation, current.rotation, "rotation"),
  } : current ?? null;
  const nextVisibility = input.visible !== undefined
    ? { ...(sceneEntry.assetVisibility ?? {}), [assetId]: input.visible }
    : sceneEntry.assetVisibility;
  const nextScene: V1Scene = {
    ...scene,
    version: scene.version + 1,
    layers: hasTransformInput && transform
      ? scene.layers.map((layer) => {
          if (!layer.assetLayer || !layer.assetLayer.assets[assetId]) return layer;
          return {
            assetLayer: {
              ...layer.assetLayer,
              assets: {
                ...layer.assetLayer.assets,
                [assetId]: { ...layer.assetLayer.assets[assetId]!, transform },
              },
            },
          };
        })
      : scene.layers,
  };
  await persistCloudSceneMutation(store, userId, manifest, nextScene, nextVisibility, []);
  return {
    scene: await getCloudSceneState(store, userId, sceneKey),
    assetId,
    transform,
    visible: input.visible ?? currentVisible,
  };
}

export async function removeCloudSceneAsset(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly assetId: string;
}): Promise<{ readonly scene: CloudSceneState; readonly removedAssetId: string }> {
  const { store, userId, sceneKey, assetId } = input;
  const { manifest, sceneEntry, scene } = await loadCloudScene(store, userId, sceneKey);
  const found = findAsset(scene, assetId);
  if (!found) throw new Error(`Unknown asset '${assetId}' in this scene`);
  const nextScene: V1Scene = {
    ...scene,
    version: scene.version + 1,
    layers: scene.layers.map((layer) => {
      if (!layer.assetLayer || !layer.assetLayer.assets[assetId]) return layer;
      const assets = Object.fromEntries(
        Object.entries(layer.assetLayer.assets).filter(([id]) => id !== assetId)
      );
      return { assetLayer: { ...layer.assetLayer, assets } };
    }),
  };
  let nextVisibility: Readonly<Record<string, boolean>> | undefined = sceneEntry.assetVisibility;
  if (sceneEntry.assetVisibility) {
    const remaining = Object.fromEntries(
      Object.entries(sceneEntry.assetVisibility).filter(([id]) => id !== assetId)
    );
    nextVisibility = Object.keys(remaining).length > 0 ? remaining : undefined;
  }
  await persistCloudSceneMutation(store, userId, manifest, nextScene, nextVisibility, [], [assetId]);
  return {
    scene: await getCloudSceneState(store, userId, sceneKey),
    removedAssetId: assetId,
  };
}

export interface LoadedCloudScene {
  readonly manifest: CloudCampaignManifest;
  readonly sceneEntry: CloudSceneEntry;
  readonly scene: V1Scene;
  readonly sceneBytes?: Uint8Array;
}

export const CLOUD_SCENE_TRANSACTION = Symbol.for("fantassist.cloud-scene-transaction");

export interface CloudSceneTransaction {
  readonly userId: string;
  readonly sceneKey: string;
  load(): LoadedCloudScene;
  persist(
    manifest: CloudCampaignManifest,
    scene: V1Scene,
    assetVisibility: Readonly<Record<string, boolean>> | undefined,
    newAssets: readonly CloudAssetEntry[],
    removedAssetIds: readonly string[]
  ): void;
}

function getCloudSceneTransaction(store: CloudBlobStore): CloudSceneTransaction | null {
  const candidate = store as CloudBlobStore & { readonly [CLOUD_SCENE_TRANSACTION]?: CloudSceneTransaction };
  return candidate[CLOUD_SCENE_TRANSACTION] ?? null;
}

export async function loadCloudScene(store: CloudBlobStore, userId: string, sceneKey: string): Promise<LoadedCloudScene> {
  const slash = sceneKey.indexOf("/");
  if (slash <= 0) throw new Error("sceneKey must use the campaignId/sceneId format");
  const campaignId = sceneKey.slice(0, slash);
  if (!isSafeCloudId(campaignId)) throw new Error("sceneKey contains an invalid campaign id");
  sceneIdFromKey(campaignId, sceneKey);
  const transaction = getCloudSceneTransaction(store);
  if (transaction && transaction.userId === userId && transaction.sceneKey === sceneKey) {
    return transaction.load();
  }
  const manifest = await getUserCloudCampaignManifest(store, userId, campaignId);
  if (!manifest) throw new Error("This campaign is not stored in the cloud");
  const sceneEntry = manifest.scenes.find((scene) => scene.key === sceneKey);
  if (!sceneEntry) throw new Error("This scene is not stored in the cloud");
  const bytes = await getUserCloudScene(store, userId, campaignId, sceneKey);
  if (!bytes) throw new Error("This scene is not stored in the cloud");
  const scene = decodeV1Scene(bytes);
  if (scene.id !== sceneKey) throw new Error("Cloud scene is internally inconsistent");
  return { manifest, sceneEntry, scene, sceneBytes: bytes };
}

export async function persistCloudSceneMutation(
  store: CloudBlobStore,
  userId: string,
  manifest: CloudCampaignManifest,
  scene: V1Scene,
  assetVisibility: Readonly<Record<string, boolean>> | undefined,
  newAssets: readonly CloudAssetEntry[],
  removedAssetIds: readonly string[] = []
): Promise<void> {
  const campaignId = manifest.campaign.id;
  const persistedScene = revealCloudLivePlayExploration(scene);
  const transaction = getCloudSceneTransaction(store);
  if (transaction && transaction.userId === userId && transaction.sceneKey === scene.id) {
    transaction.persist(manifest, persistedScene, assetVisibility, newAssets, removedAssetIds);
    return;
  }
  const bytes = encodeV1Scene(persistedScene);
  await putUserCloudScene(store, userId, campaignId, scene.id, bytes);
  const nextEntry: CloudSceneEntry = {
    key: scene.id,
    name: scene.name,
    version: scene.version,
    size: bytes.byteLength,
    ...(assetVisibility ? { assetVisibility } : {}),
  };
  const removed = new Set(removedAssetIds);
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    ...manifest,
    updatedAt: new Date().toISOString(),
    scenes: manifest.scenes.map((entry) => entry.key === scene.id ? nextEntry : entry),
    assets: [...manifest.assets.filter((asset) => !removed.has(asset.id)), ...newAssets],
  }, { expectedUpdatedAt: manifest.updatedAt });
}

function revealCloudLivePlayExploration(scene: V1Scene): V1Scene {
  if (!scene.livePlay?.active) return scene;
  const document = projectV1Scene(scene);
  const revealed = revealExplored(document);
  if (revealed.livePlay === document.livePlay) return scene;
  return { ...scene, livePlay: persistLivePlayState(revealed.livePlay) };
}

function insertAsset(scene: V1Scene, asset: V1Asset, requestedLayerId: string | undefined): { readonly scene: V1Scene; readonly layerId: string } {
  const topAssetLayer = [...scene.layers].reverse().find((layer) => layer.assetLayer)?.assetLayer;
  const targetId = requestedLayerId ?? topAssetLayer?.id;
  if (requestedLayerId && !scene.layers.some((layer) => layer.assetLayer?.id === requestedLayerId)) {
    throw new Error(`Unknown asset layer '${requestedLayerId}'`);
  }
  if (!targetId) {
    const created: V1AssetLayer = {
      id: randomUUID(),
      name: "Assets",
      visible: true,
      type: 0,
      assets: { [asset.id]: asset },
    };
    return { scene: { ...scene, layers: [...scene.layers, { assetLayer: created }] }, layerId: created.id };
  }
  return {
    layerId: targetId,
    scene: {
      ...scene,
      layers: scene.layers.map((layer) => layer.assetLayer?.id === targetId
        ? { assetLayer: { ...layer.assetLayer, assets: { ...layer.assetLayer.assets, [asset.id]: asset } } }
        : layer),
    },
  };
}

function findAsset(scene: V1Scene, assetId: string): { readonly asset: V1Asset; readonly layer: V1AssetLayer } | null {
  for (const layer of scene.layers) {
    if (!layer.assetLayer) continue;
    const asset = layer.assetLayer.assets[assetId];
    if (asset) return { asset, layer: layer.assetLayer };
  }
  return null;
}

function resolveAssetTransform(
  scene: V1Scene,
  image: DecodedToolImage,
  input: { readonly x?: number; readonly y?: number; readonly width?: number; readonly height?: number; readonly rotation?: number }
): NonNullable<V1Asset["transform"]> {
  const aspect = image.width / image.height;
  const table = scene.table;
  const bounds = getTableBounds({
    originGrid: table?.offset,
    scale: table?.scale,
    displayGrid: table?.displayGrid ?? false,
  }, DEFAULT_DISPLAY);
  let width: number;
  let height: number;
  if (input.width !== undefined) {
    width = readPositive(input.width, 0, "width");
    height = input.height !== undefined ? readPositive(input.height, width / aspect, "height") : width / aspect;
  } else if (input.height !== undefined) {
    height = readPositive(input.height, 0, "height");
    width = height * aspect;
  } else {
    height = bounds.height * 0.5;
    width = height * aspect;
    const maxWidth = bounds.width * 0.6;
    if (width > maxWidth) {
      width = maxWidth;
      height = width / aspect;
    }
  }
  const x = input.x !== undefined
    ? readFinite(input.x, 0, "x")
    : bounds.left + (bounds.width - width) / 2;
  const y = input.y !== undefined
    ? readFinite(input.y, 0, "y")
    : bounds.top + (bounds.height - height) / 2;
  const rotation = input.rotation !== undefined ? readFinite(input.rotation, 0, "rotation") : 0;
  return { x: roundValue(x), y: roundValue(y), rotation: roundValue(rotation), width: roundValue(width), height: roundValue(height) };
}

function normalizeName(value: string, subject: "Scene" | "Asset"): string {
  if (typeof value !== "string") throw new Error(`${subject} name must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${subject} name is required`);
  if (trimmed.length > 120) throw new Error(`${subject} name must be 120 characters or fewer`);
  return trimmed;
}

function readFinite(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

function readPositive(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a positive finite number`);
  return value;
}

function roundValue(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

async function fetchImageUrl(urlString: string): Promise<Uint8Array> {
  let current = urlString;
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const url = validateImageUrl(current);
    await assertPublicHost(new URL(url).hostname);
    const response = await fetch(url, {
      redirect: "manual",
      headers: { accept: "image/*" },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Image URL redirected without a location");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error(`Image URL returned HTTP ${response.status}`);
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_TOOL_IMAGE_BYTES) {
      throw new Error(`Image is too large; the maximum size is ${Math.floor(MAX_TOOL_IMAGE_BYTES / 1024 / 1024)} MB`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_TOOL_IMAGE_BYTES) {
      throw new Error(`Image is too large; the maximum size is ${Math.floor(MAX_TOOL_IMAGE_BYTES / 1024 / 1024)} MB`);
    }
    return bytes;
  }
  throw new Error("Image URL redirected too many times");
}

function validateImageUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("imageUrl must be a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("imageUrl must use https");
  if (url.username || url.password) throw new Error("imageUrl must not include credentials");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || isPrivateAddress(hostname)) {
    throw new Error("imageUrl must use a public host");
  }
  return url.toString();
}

async function assertPublicHost(hostname: string): Promise<void> {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(normalized)) {
    if (isPrivateAddress(normalized)) throw new Error("imageUrl must use a public host");
    return;
  }
  let addresses: readonly { readonly address: string; readonly family: number }[];
  try {
    addresses = await lookup(normalized, { all: true, verbatim: true });
  } catch {
    throw new Error("imageUrl host could not be resolved");
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("imageUrl must use a public host");
  }
}

function isPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  if (isIP(lower) === 4) {
    const octets = lower.split(".").map(Number);
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = octets as [number, number, number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(lower) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    if (lower === "::" || lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd")
      || lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")
      || lower.startsWith("ff")) {
      return true;
    }
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hexMapped) {
      const high = parseInt(hexMapped[1]!, 16);
      const low = parseInt(hexMapped[2]!, 16);
      return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return false;
  }
  return true;
}
