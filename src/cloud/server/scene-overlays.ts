import { createHash, randomBytes, randomUUID } from "node:crypto";

import { mcpIdempotencyPath, type CloudAssetEntry, type CloudCampaignManifest } from "../contracts";
import type {
  V1Color,
  V1Effect,
  V1EffectColor,
  V1EffectsLayer,
  V1FogLayer,
  V1Layer,
  V1LightSource,
  V1Marker,
  V1MarkerLayer,
  V1Polygon,
  V1Scene,
  V1Vector,
} from "../../persistence/v1/types";
import { isOpenableObstruction, markerPaletteColor } from "../../engine/scene-document";
import { MAX_TABLE_SCALE, MIN_TABLE_SCALE } from "../../engine/table-camera";
import type { ObstructionKind, SceneEnvironment } from "../../engine/scene-document";
import { putUserCloudScene, saveUserCloudCampaignManifest } from "./campaigns";
import { persistSceneEnvironment, projectSceneEnvironment } from "../../persistence/v1/scene-environment";
import { persistLivePlayState, projectLivePlayState } from "../../persistence/v1/scene-live-play";
import { isObstructionKind, persistObstructionKind, projectObstructionKind } from "../../persistence/v1/scene-obstruction";
import { encodeV1Scene } from "../../persistence/v1/scene-codec";
import type { CloudBlobStore } from "./blob-store";
import {
  buildCloudSceneState,
  CLOUD_SCENE_TRANSACTION,
  getCloudSceneState,
  loadCloudScene,
  persistCloudSceneMutation,
  removeCloudSceneAsset,
  updateCloudSceneAssetTransform,
  type CloudEffectState,
  type CloudLightState,
  type CloudMarkerState,
  type CloudPolygonState,
  type CloudSceneState,
  type CloudSceneTransaction,
  type LoadedCloudScene,
} from "./scene-editing";

export type FogPolygonCollection = "fog" | "clear";
export const EFFECT_KINDS = [
  "rain", "embers", "fireflies", "cloud", "acid-pool", "lava-pool", "ice-field",
  "creeping-vines", "underwater-caustics", "heat-shimmer", "rgb-shift", "arc-lightning", "spider-webs", "vortex", "portal", "wall-of-fire",
] as const;
export type EffectKind = (typeof EFFECT_KINDS)[number];
export const EFFECT_KIND_ALIASES = [
  "water-caustics", "caustics", "water_caustics", "waterCaustics", "underwater_caustics", "underwaterCaustics",
  "lava", "lava_pool", "lavaPool", "lava-lake", "magma", "magma-pool", "magma_pool", "magmaPool",
  "acid", "acid_pool", "acidPool",
  "ice", "ice_field", "iceField",
  "vines", "creeping_vines", "creepingVines", "creeping-vine",
  "wall_of_fire", "wallOfFire", "fire-wall", "firewall",
  "firefly", "fire-flies", "fireFlies",
  "snow", "snowfall", "snow-fall", "blizzard",
  "sleet", "freezing-rain", "hail", "hailstorm",
  "drizzle", "downpour", "storm", "rainfall", "precipitation",
  "heat-haze", "heat_haze", "heatHaze", "heat-distortion", "heat_distortion", "heatDistortion",
  "mirage", "thermal-haze", "thermal_haze", "thermalHaze", "hot-air", "hot_air", "hotAir",
  "rgb_shift", "rgbShift", "rgb-split", "rgb_split", "rgbSplit",
  "chromatic", "chromatic-aberration", "chromatic_aberration", "chromaticAberration",
  "chromatic-shift", "chromatic_shift", "chromaticShift",
  "color-aberration", "color_aberration", "colorAberration", "color-shift", "color_shift", "colorShift",
  "prism", "prism-shift", "prism_shift", "prismShift", "red-green-blue",
  "lightning", "lightning-arc", "lightning_arc", "lightningArc",
  "electric-arc", "electric_arc", "electricArc", "electricity",
  "arc_lightning", "arcLightning",
  "thunder", "thunderbolt", "lightning-storm", "lightning_storm", "lightningStorm",
  "chain-lightning", "chain_lightning", "chainLightning",
  "spider-web", "spider_web", "spiderWeb", "spiderweb", "spiderwebs",
  "web", "webs", "cobweb", "cobwebs", "webbing",
] as const;
export const EFFECT_KIND_INPUTS = [...EFFECT_KINDS, ...EFFECT_KIND_ALIASES] as const;
export type EffectKindAlias = (typeof EFFECT_KIND_ALIASES)[number];
export type EffectKindInput = EffectKind | EffectKindAlias | (string & {});

export interface GridPointInput {
  readonly x: number;
  readonly y: number;
}

export interface RgbColorInput {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface RgbaColorInput extends RgbColorInput {
  readonly a?: number;
}

export interface LightInput {
  readonly position: GridPointInput;
  readonly brightLightDistance?: number;
  readonly dimLightDistance?: number;
  readonly color?: RgbaColorInput;
}

export interface EffectInput {
  readonly kind: EffectKindInput;
  readonly vertices?: readonly GridPointInput[];
  readonly position?: GridPointInput;
  readonly name?: string;
  readonly visible?: boolean;
  readonly color?: RgbColorInput;
  readonly opacity?: number;
  readonly seed?: number;
  readonly density?: number;
  readonly speed?: number;
  readonly dropSize?: number;
  readonly particleSize?: number;
  readonly coverage?: number;
  readonly bubbles?: number;
  readonly crust?: number;
  readonly minTemperature?: number;
  readonly maxTemperature?: number;
  readonly frost?: number;
  readonly growth?: number;
  readonly swirl?: number;
  readonly eyeSize?: number;
  readonly clockwise?: boolean;
  readonly radius?: number;
  readonly rim?: number;
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}

export interface UpdateEffectInput {
  readonly vertices?: readonly GridPointInput[];
  readonly position?: GridPointInput;
  readonly name?: string;
  readonly visible?: boolean;
  readonly color?: RgbColorInput;
  readonly opacity?: number;
  readonly seed?: number;
  readonly density?: number;
  readonly speed?: number;
  readonly dropSize?: number;
  readonly particleSize?: number;
  readonly coverage?: number;
  readonly bubbles?: number;
  readonly crust?: number;
  readonly minTemperature?: number;
  readonly maxTemperature?: number;
  readonly frost?: number;
  readonly growth?: number;
  readonly swirl?: number;
  readonly eyeSize?: number;
  readonly clockwise?: boolean;
  readonly radius?: number;
  readonly rim?: number;
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}

const EFFECT_PARAMS: Readonly<Record<EffectKind, readonly (keyof UpdateEffectInput)[]>> = {
  rain: ["density", "speed", "dropSize"],
  embers: ["density", "speed", "particleSize"],
  fireflies: ["density", "speed", "particleSize"],
  cloud: ["coverage", "speed", "scale", "turbulence"],
  "acid-pool": ["bubbles", "speed", "scale", "turbulence"],
  "lava-pool": ["crust", "minTemperature", "maxTemperature", "speed", "scale", "turbulence"],
  "ice-field": ["frost", "speed", "scale", "turbulence"],
  "creeping-vines": ["growth", "speed", "scale", "turbulence"],
  "underwater-caustics": ["intensity", "speed", "scale", "turbulence"],
  "heat-shimmer": ["intensity", "speed", "scale", "turbulence"],
  "rgb-shift": ["intensity", "speed", "scale", "turbulence"],
  "arc-lightning": ["width", "intensity", "speed", "scale", "turbulence"],
  "spider-webs": ["coverage", "speed", "scale", "turbulence"],
  vortex: ["swirl", "eyeSize", "clockwise", "speed", "turbulence"],
  portal: ["position", "radius", "swirl", "rim", "speed", "turbulence"],
  "wall-of-fire": ["width", "intensity", "speed", "turbulence"],
};

const EFFECT_DEFAULTS: Readonly<Record<EffectKind, {
  readonly name: string;
  readonly color: V1EffectColor;
  readonly opacity: number;
  readonly density?: number;
  readonly speed: number;
  readonly dropSize?: number;
  readonly particleSize?: number;
  readonly coverage?: number;
  readonly bubbles?: number;
  readonly crust?: number;
  readonly minTemperature?: number;
  readonly maxTemperature?: number;
  readonly frost?: number;
  readonly growth?: number;
  readonly swirl?: number;
  readonly eyeSize?: number;
  readonly clockwise?: boolean;
  readonly radius?: number;
  readonly rim?: number;
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}>> = {
  rain: { name: "Rain", color: { r: 166, g: 211, b: 255 }, opacity: 0.2, density: 3.5, speed: 9, dropSize: 0.3 },
  embers: { name: "Embers", color: { r: 255, g: 113, b: 42 }, opacity: 0.78, density: 1.6, speed: 1.2, particleSize: 0.12 },
  fireflies: { name: "Fireflies", color: { r: 224, g: 255, b: 122 }, opacity: 0.9, density: 0.35, speed: 0.9, particleSize: 0.09 },
  cloud: { name: "Cloud", color: { r: 96, g: 101, b: 110 }, opacity: 0.64, coverage: 0.58, speed: 0.18, scale: 3, turbulence: 0.65 },
  "acid-pool": { name: "Acid Pool", color: { r: 118, g: 222, b: 74 }, opacity: 0.86, bubbles: 0.6, speed: 0.34, scale: 2.4, turbulence: 0.72 },
  "lava-pool": { name: "Lava Pool", color: { r: 255, g: 94, b: 24 }, opacity: 0.95, crust: 0.58, minTemperature: 400, maxTemperature: 6000, speed: 0.22, scale: 2.6, turbulence: 0.65 },
  "ice-field": { name: "Ice Field", color: { r: 146, g: 218, b: 255 }, opacity: 0.88, frost: 0.55, speed: 0.24, scale: 2.8, turbulence: 0.58 },
  "creeping-vines": { name: "Creeping Vines", color: { r: 84, g: 168, b: 76 }, opacity: 0.94, growth: 0.65, speed: 0.28, scale: 2.4, turbulence: 0.68 },
  "underwater-caustics": { name: "Underwater Caustics", color: { r: 118, g: 214, b: 255 }, opacity: 0.82, intensity: 0.72, speed: 0.32, scale: 3.2, turbulence: 0.62 },
  "heat-shimmer": { name: "Heat Shimmer", color: { r: 255, g: 232, b: 196 }, opacity: 0.82, intensity: 0.62, speed: 0.42, scale: 2.4, turbulence: 0.68 },
  "rgb-shift": { name: "RGB Shift", color: { r: 255, g: 255, b: 255 }, opacity: 0.9, intensity: 0.74, speed: 0.54, scale: 2.2, turbulence: 0.74 },
  "arc-lightning": { name: "Arc Lightning", color: { r: 160, g: 220, b: 255 }, opacity: 0.95, width: 1.6, intensity: 0.88, speed: 0.85, scale: 3.2, turbulence: 0.68 },
  "spider-webs": { name: "Spider Webs", color: { r: 214, g: 230, b: 246 }, opacity: 0.84, coverage: 0.72, speed: 0.22, scale: 2.6, turbulence: 0.42 },
  vortex: { name: "Vortex", color: { r: 111, g: 190, b: 255 }, opacity: 0.9, swirl: 0.65, eyeSize: 0.16, clockwise: true, speed: 0.34, turbulence: 0.64 },
  portal: { name: "Portal", color: { r: 112, g: 62, b: 255 }, opacity: 0.92, swirl: 0.7, rim: 0.55, speed: 0.35, turbulence: 0.6 },
  "wall-of-fire": { name: "Wall of Fire", color: { r: 255, g: 91, b: 24 }, opacity: 0.9, width: 1.2, intensity: 0.86, speed: 1.3, turbulence: 0.78 },
};

const PRECIPITATION_PRESETS: Readonly<Record<string, Partial<{
  readonly name: string;
  readonly color: V1EffectColor;
  readonly opacity: number;
  readonly density: number;
  readonly speed: number;
  readonly dropSize: number;
}>>> = {
  snow: { name: "Snow", color: { r: 235, g: 243, b: 255 }, opacity: 0.84, density: 1.7, speed: 1.4, dropSize: 0.8 },
  "snow-fall": { name: "Snow", color: { r: 235, g: 243, b: 255 }, opacity: 0.84, density: 1.7, speed: 1.4, dropSize: 0.8 },
  blizzard: { name: "Blizzard", color: { r: 226, g: 238, b: 255 }, opacity: 0.9, density: 5.5, speed: 3.2, dropSize: 0.7 },
  sleet: { name: "Sleet", color: { r: 198, g: 220, b: 236 }, opacity: 0.66, density: 2.6, speed: 3.8, dropSize: 0.4 },
  "freezing-rain": { name: "Freezing Rain", color: { r: 190, g: 225, b: 245 }, opacity: 0.58, density: 2.8, speed: 5.5, dropSize: 0.32 },
  hail: { name: "Hail", color: { r: 224, g: 240, b: 255 }, opacity: 0.9, density: 1.2, speed: 15, dropSize: 0.55 },
  hailstorm: { name: "Hailstorm", color: { r: 214, g: 235, b: 255 }, opacity: 0.92, density: 3.5, speed: 18, dropSize: 0.55 },
  drizzle: { name: "Drizzle", color: { r: 166, g: 211, b: 255 }, opacity: 0.24, density: 1.2, speed: 4.5, dropSize: 0.16 },
  downpour: { name: "Downpour", color: { r: 150, g: 190, b: 230 }, opacity: 0.42, density: 7, speed: 18, dropSize: 0.38 },
  storm: { name: "Storm", color: { r: 150, g: 180, b: 215 }, opacity: 0.46, density: 8, speed: 20, dropSize: 0.4 },
};

function precipitationAliasDefaults(value: unknown): Partial<{
  readonly name: string;
  readonly color: V1EffectColor;
  readonly opacity: number;
  readonly density: number;
  readonly speed: number;
  readonly dropSize: number;
}> | undefined {
  const key = normalizedEffectKindKey(value);
  if (!key || key === "rain" || key === "rainfall" || key === "precipitation") return undefined;
  if (key === "snowfall") return PRECIPITATION_PRESETS.snow;
  return PRECIPITATION_PRESETS[key];
}

export async function addCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly vertices: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
  readonly layerId?: string;
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex: number;
  readonly polygon: CloudPolygonState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const vertices = normalizeClosedPolygon(input.vertices, "Fog polygon");
  const ensured = ensureFogLayer(scene, input.layerId);
  const key = input.collection === "fog" ? "fogPolygons" : "fogClearPolygons";
  const existing = ensured.layer[key];
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const id = normalizeEntityId(input.id, collectSceneEntityIds(scene), "Fog polygon");
  const name = normalizeOptionalEntityName(input.name, "Fog polygon");
  const polygon: V1Polygon = {
    id,
    ...(name ? { name } : {}),
    type: input.collection === "fog" ? 0 : 1,
    verticies: vertices,
    visibleOnTable: input.visibleOnTable ?? true,
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    [key]: [...existing.slice(0, insertionIndex), polygon, ...existing.slice(insertionIndex)],
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return {
    scene: state,
    layerId: updatedLayer.id,
    collection: input.collection,
    polygonIndex: insertionIndex,
    polygon: {
      index: insertionIndex,
      id,
      name: name ?? null,
      layerId: updatedLayer.id,
      vertices: vertices.map(copyVector),
      visibleOnTable: polygon.visibleOnTable,
    },
  };
}

export async function updateCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex?: number;
  readonly polygonId?: string;
  readonly layerId?: string;
  readonly vertices?: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
  readonly name?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex: number;
  readonly polygon: CloudPolygonState;
}> {
  if (input.vertices === undefined && input.visibleOnTable === undefined && input.name === undefined) {
    throw new Error("Provide at least one of vertices, visibleOnTable, or name");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const key = input.collection === "fog" ? "fogPolygons" : "fogClearPolygons";
  const existing = ensured.layer[key];
  const label = input.collection === "fog" ? "fog polygon" : "clear-fog polygon";
  const polygonIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.polygonIndex,
    id: input.polygonId,
    label,
    items: existing,
  });
  const current = existing[polygonIndex]!;
  const nextName = input.name !== undefined ? normalizeOptionalEntityName(input.name, "Fog polygon") : current.name;
  const polygon: V1Polygon = {
    ...(current.id ? { id: current.id } : {}),
    ...(nextName ? { name: nextName } : {}),
    type: input.collection === "fog" ? 0 : 1,
    verticies: input.vertices !== undefined ? normalizeClosedPolygon(input.vertices, "Fog polygon") : current.verticies.map(copyVector),
    visibleOnTable: input.visibleOnTable ?? current.visibleOnTable,
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    [key]: existing.map((candidate, index) => index === polygonIndex ? polygon : candidate),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return {
    scene: state,
    layerId: updatedLayer.id,
    collection: input.collection,
    polygonIndex,
    polygon: {
      index: polygonIndex,
      id: polygon.id ?? null,
      name: polygon.name ?? null,
      layerId: updatedLayer.id,
      vertices: polygon.verticies.map(copyVector),
      visibleOnTable: polygon.visibleOnTable,
    },
  };
}

export async function removeCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex?: number;
  readonly polygonId?: string;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly collection: FogPolygonCollection;
  readonly removedIndex: number;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const key = input.collection === "fog" ? "fogPolygons" : "fogClearPolygons";
  const existing = ensured.layer[key];
  const polygonIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.polygonIndex,
    id: input.polygonId,
    label: input.collection === "fog" ? "fog polygon" : "clear-fog polygon",
    items: existing,
  });
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    [key]: existing.filter((_, index) => index !== polygonIndex),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    collection: input.collection,
    removedIndex: polygonIndex,
  };
}

export async function addCloudSceneWall(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly vertices: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
  readonly kind?: ObstructionKind;
  readonly open?: boolean;
  readonly layerId?: string;
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly wallIndex: number;
  readonly wall: CloudPolygonState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const vertices = normalizeOpenPath(input.vertices, "Wall", true);
  const kind = normalizeObstructionKind(input.kind);
  const open = normalizeObstructionOpen(kind, input.open);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const id = normalizeEntityId(input.id, collectSceneEntityIds(scene), "Wall");
  const name = normalizeOptionalEntityName(input.name, "Wall");
  const obstructionKind = persistObstructionKind(kind);
  const wall: V1Polygon = {
    id,
    ...(name ? { name } : {}),
    type: 2,
    verticies: vertices,
    visibleOnTable: input.visibleOnTable ?? true,
    ...(obstructionKind !== undefined ? { obstructionKind } : {}),
    ...(open ? { open: true } : {}),
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    obstructionPolygons: [...existing.slice(0, insertionIndex), wall, ...existing.slice(insertionIndex)],
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    wallIndex: insertionIndex,
    wall: {
      index: insertionIndex,
      id,
      name: name ?? null,
      layerId: updatedLayer.id,
      vertices: vertices.map(copyVector),
      visibleOnTable: wall.visibleOnTable,
      obstructionKind: kind,
      open,
    },
  };
}

export async function updateCloudSceneWall(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly wallIndex?: number;
  readonly wallId?: string;
  readonly layerId?: string;
  readonly vertices?: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
  readonly name?: string;
  readonly kind?: ObstructionKind;
  readonly open?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly wallIndex: number;
  readonly wall: CloudPolygonState;
}> {
  if (
    input.vertices === undefined &&
    input.visibleOnTable === undefined &&
    input.name === undefined &&
    input.kind === undefined &&
    input.open === undefined
  ) {
    throw new Error("Provide at least one of vertices, visibleOnTable, name, kind, or open");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const wallIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.wallIndex,
    id: input.wallId,
    label: "wall",
    items: existing,
  });
  const current = existing[wallIndex]!;
  const currentKind = projectObstructionKind(current.obstructionKind);
  const kind = input.kind !== undefined ? normalizeObstructionKind(input.kind) : currentKind;
  if (input.open === true && !isOpenableObstruction(kind)) {
    throw new Error("Only doors and portcullises can be open");
  }
  if (input.open !== undefined && typeof input.open !== "boolean") {
    throw new Error("open must be a boolean");
  }
  const open = isOpenableObstruction(kind) ? (input.open ?? current.open === true) : false;
  const nextName = input.name !== undefined ? normalizeOptionalEntityName(input.name, "Wall") : current.name;
  const obstructionKind = persistObstructionKind(kind);
  const wall: V1Polygon = {
    ...(current.id ? { id: current.id } : {}),
    ...(nextName ? { name: nextName } : {}),
    type: 2,
    verticies: input.vertices !== undefined ? normalizeOpenPath(input.vertices, "Wall", true) : current.verticies.map(copyVector),
    visibleOnTable: input.visibleOnTable ?? current.visibleOnTable,
    ...(obstructionKind !== undefined ? { obstructionKind } : {}),
    ...(open ? { open: true } : {}),
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    obstructionPolygons: existing.map((candidate, index) => index === wallIndex ? wall : candidate),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    wallIndex,
    wall: {
      index: wallIndex,
      id: wall.id ?? null,
      name: wall.name ?? null,
      layerId: updatedLayer.id,
      vertices: wall.verticies.map(copyVector),
      visibleOnTable: wall.visibleOnTable,
      obstructionKind: kind,
      open,
    },
  };
}

function normalizeObstructionKind(value: ObstructionKind | undefined): ObstructionKind {
  if (value === undefined) return "wall";
  if (!isObstructionKind(value)) throw new Error("Wall kind must be wall, door, window, or portcullis");
  return value;
}

function normalizeObstructionOpen(kind: ObstructionKind, value: boolean | undefined): boolean {
  if (value !== undefined && typeof value !== "boolean") throw new Error("open must be a boolean");
  if (value === true && !isOpenableObstruction(kind)) {
    throw new Error("Only doors and portcullises can be open");
  }
  return isOpenableObstruction(kind) && value === true;
}

export async function removeCloudSceneWall(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly wallIndex?: number;
  readonly wallId?: string;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedIndex: number;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const wallIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.wallIndex,
    id: input.wallId,
    label: "wall",
    items: existing,
  });
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    obstructionPolygons: existing.filter((_, index) => index !== wallIndex),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    removedIndex: wallIndex,
  };
}

export async function addCloudSceneLight(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly light: LightInput;
  readonly layerId?: string;
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly lightIndex: number;
  readonly light: CloudLightState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.lightSources;
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const id = normalizeEntityId(input.id, collectSceneEntityIds(scene), "Light");
  const name = normalizeOptionalEntityName(input.name, "Light");
  const light = {
    ...normalizeNewLight(input.light),
    id,
    ...(name ? { name } : {}),
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    lightSources: [...existing.slice(0, insertionIndex), light, ...existing.slice(insertionIndex)],
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return {
    scene: state,
    layerId: updatedLayer.id,
    lightIndex: insertionIndex,
    light: lightStateFor(updatedLayer.id, insertionIndex, light),
  };
}

export async function updateCloudSceneLight(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly lightIndex?: number;
  readonly lightId?: string;
  readonly layerId?: string;
  readonly position?: GridPointInput;
  readonly brightLightDistance?: number;
  readonly dimLightDistance?: number;
  readonly color?: RgbaColorInput;
  readonly name?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly lightIndex: number;
  readonly light: CloudLightState;
}> {
  if (input.position === undefined && input.brightLightDistance === undefined
    && input.dimLightDistance === undefined && input.color === undefined && input.name === undefined) {
    throw new Error("Provide at least one of position, brightLightDistance, dimLightDistance, color, or name");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.lightSources;
  const lightIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.lightIndex,
    id: input.lightId,
    label: "light",
    items: existing,
  });
  const current = existing[lightIndex]!;
  const position = input.position !== undefined ? normalizePoint(input.position, "Light position") : copyVector(current.position ?? { x: 0, y: 0 });
  const bright = readFinite(input.brightLightDistance, current.brightLightDistance, "brightLightDistance");
  const dim = readFinite(input.dimLightDistance, current.dimLightDistance, "dimLightDistance");
  validateLightDistances(bright, dim);
  const color = input.color !== undefined
    ? normalizeRgbaColor(input.color, "Light color")
    : normalizeRgbaColor(current.color ?? { r: 255, g: 255, b: 255, a: 255 }, "Light color");
  const nextName = input.name !== undefined ? normalizeOptionalEntityName(input.name, "Light") : current.name;
  const light: V1LightSource = {
    ...(current.id ? { id: current.id } : {}),
    ...(nextName ? { name: nextName } : {}),
    position,
    brightLightDistance: bright,
    dimLightDistance: dim,
    color,
  };
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    lightSources: existing.map((candidate, index) => index === lightIndex ? light : candidate),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    lightIndex,
    light: lightStateFor(updatedLayer.id, lightIndex, light),
  };
}

export async function removeCloudSceneLight(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly lightIndex?: number;
  readonly lightId?: string;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedIndex: number;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.lightSources;
  const lightIndex = locateCollectionIndex({
    layerId: ensured.layer.id,
    index: input.lightIndex,
    id: input.lightId,
    label: "light",
    items: existing,
  });
  const updatedLayer: V1FogLayer = {
    ...ensured.layer,
    lightSources: existing.filter((_, index) => index !== lightIndex),
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    removedIndex: lightIndex,
  };
}

export async function addCloudSceneEffect(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly effect: EffectInput;
  readonly layerId?: string;
  readonly index?: number;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly effect: CloudEffectState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureEffectsLayer(scene, input.layerId);
  const effect = normalizeNewEffect(input.effect);
  const existing = ensured.layer.effects;
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const updatedLayer: V1EffectsLayer = {
    ...ensured.layer,
    effects: [...existing.slice(0, insertionIndex), effect, ...existing.slice(insertionIndex)],
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return {
    scene: state,
    layerId: updatedLayer.id,
    effect: findEffectState(state, updatedLayer.id, effectIdOf(effect)!),
  };
}

export async function updateCloudSceneEffect(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly effectId: string;
  readonly layerId?: string;
  readonly update: UpdateEffectInput;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly effect: CloudEffectState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const update = input.update;
  if (Object.values(update).every((value) => value === undefined)) {
    throw new Error("Provide at least one effect field to update");
  }
  const located = locateEffect(scene, input.effectId, input.layerId);
  if (!located) throw new Error(`Unknown effect '${input.effectId}' in this scene`);
  const { layerIndex, effectIndex, layer } = located;
  const current = layer.effects[effectIndex]!;
  const currentKind = effectKindOf(current);
  if (!currentKind) throw new Error("Stored effect has an unsupported kind");
  validateEffectParamKeys(update, currentKind);
  const nextEffect = mergeEffect(current, update);
  const updatedLayer: V1EffectsLayer = {
    ...layer,
    effects: layer.effects.map((candidate, index) => index === effectIndex ? nextEffect : candidate),
  };
  const nextScene = withVersionAndLayer(scene, scene, layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return {
    scene: state,
    layerId: updatedLayer.id,
    effect: findEffectState(state, updatedLayer.id, input.effectId),
  };
}

export async function removeCloudSceneEffect(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly effectId: string;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedEffectId: string;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const located = locateEffect(scene, input.effectId, input.layerId);
  if (!located) throw new Error(`Unknown effect '${input.effectId}' in this scene`);
  const updatedLayer: V1EffectsLayer = {
    ...located.layer,
    effects: located.layer.effects.filter((_, index) => index !== located.effectIndex),
  };
  const nextScene = withVersionAndLayer(scene, scene, located.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    removedEffectId: input.effectId,
  };
}

export async function updateCloudSceneEnvironment(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly gridColor?: RgbColorInput | null;
  readonly gridOpacity?: number;
  readonly ambientColor?: RgbColorInput;
  readonly ambientIntensity?: number;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly environment: SceneEnvironment;
}> {
  if (
    input.gridColor === undefined &&
    input.gridOpacity === undefined &&
    input.ambientColor === undefined &&
    input.ambientIntensity === undefined
  ) {
    throw new Error("Provide at least one of gridColor, gridOpacity, ambientColor, or ambientIntensity");
  }
  if (input.gridOpacity !== undefined && (!Number.isFinite(input.gridOpacity) || input.gridOpacity < 0 || input.gridOpacity > 1)) {
    throw new Error("gridOpacity must be between 0 and 1");
  }
  if (input.ambientIntensity !== undefined && (!Number.isFinite(input.ambientIntensity) || input.ambientIntensity < 0 || input.ambientIntensity > 1)) {
    throw new Error("ambientIntensity must be between 0 and 1");
  }
  const gridColor = input.gridColor === undefined
    ? undefined
    : input.gridColor === null
      ? null
      : normalizeRgbColor(input.gridColor, "gridColor");
  const ambientColor = input.ambientColor === undefined
    ? undefined
    : normalizeRgbColor(input.ambientColor, "ambientColor");
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const current = projectSceneEnvironment(scene.environment);
  const next: SceneEnvironment = {
    grid: {
      color: gridColor === undefined ? current.grid.color : gridColor,
      opacity: input.gridOpacity ?? current.grid.opacity,
    },
    ambient: {
      color: ambientColor ?? current.ambient.color,
      intensity: input.ambientIntensity ?? current.ambient.intensity,
    },
  };
  const nextScene: V1Scene = {
    ...scene,
    version: scene.version + 1,
    environment: persistSceneEnvironment(next),
  };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    environment: next,
  };
}

export async function updateCloudSceneConfig(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly name?: string;
  readonly displayGrid?: boolean;
  readonly gridOffset?: GridPointInput;
  readonly gridScale?: number;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly name: string;
  readonly table: CloudSceneState["table"];
}> {
  if (
    input.name === undefined &&
    input.displayGrid === undefined &&
    input.gridOffset === undefined &&
    input.gridScale === undefined
  ) {
    throw new Error("Provide at least one of name, displayGrid, gridOffset, or gridScale");
  }
  if (input.displayGrid !== undefined && typeof input.displayGrid !== "boolean") {
    throw new Error("displayGrid must be a boolean");
  }
  if (
    input.gridScale !== undefined &&
    (!Number.isFinite(input.gridScale) || input.gridScale < MIN_TABLE_SCALE || input.gridScale > MAX_TABLE_SCALE)
  ) {
    throw new Error(`gridScale must be between ${MIN_TABLE_SCALE} and ${MAX_TABLE_SCALE}`);
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const currentTable = scene.table;
  const name = input.name !== undefined ? normalizeName(input.name, "Scene") : scene.name;
  const offset = input.gridOffset !== undefined
    ? normalizePoint(input.gridOffset, "gridOffset")
    : currentTable?.offset ? copyVector(currentTable.offset) : { x: 0, y: 0 };
  const table = {
    displayGrid: input.displayGrid ?? currentTable?.displayGrid ?? false,
    offset,
    rotation: currentTable?.rotation ?? 0,
    scale: input.gridScale ?? currentTable?.scale ?? 1,
  };
  const nextScene: V1Scene = {
    ...scene,
    name,
    version: scene.version + 1,
    table,
  };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return { scene: state, name: state.sceneName, table: state.table };
}

export async function addCloudSceneLayer(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly type: "assets" | "fog" | "effects" | "markers";
  readonly name?: string;
  readonly visible?: boolean;
  readonly position?: "top" | "bottom" | "above" | "below";
  readonly relativeLayerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly layerIndex: number;
  readonly visualOrder: readonly string[];
}> {
  const layerType = input.type;
  if (!["assets", "fog", "effects", "markers"].includes(layerType)) {
    throw new Error("Layer type must be assets, fog, effects, or markers");
  }
  if (input.visible !== undefined && typeof input.visible !== "boolean") {
    throw new Error("visible must be a boolean");
  }
  const position = input.position ?? "top";
  if (!["top", "bottom", "above", "below"].includes(position)) {
    throw new Error("Layer position must be top, bottom, above, or below");
  }
  if ((position === "above" || position === "below") && !input.relativeLayerId) {
    throw new Error(`relativeLayerId is required when position is '${position}'`);
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const counts: Record<string, number> = { assets: 0, fog: 0, effects: 0, markers: 0 };
  for (const layer of scene.layers) {
    if (layer.assetLayer) counts.assets += 1;
    else if (layer.fogLayer) counts.fog += 1;
    else if (layer.effectsLayer) counts.effects += 1;
    else if (layer.markerLayer) counts.markers += 1;
  }
  const baseName = layerType === "assets" ? "Assets" : layerType === "fog" ? "Fog" : layerType === "effects" ? "Effects" : "Players";
  const name = input.name !== undefined ? normalizeName(input.name, "Layer") : `${baseName} ${counts[layerType] + 1}`;
  const visible = input.visible ?? true;
  const layerId = randomUUID();
  const layer: V1Layer = layerType === "assets"
    ? { assetLayer: { id: layerId, name, visible, type: 0, assets: {} } }
    : layerType === "fog"
      ? { fogLayer: { id: layerId, name, visible, type: 1, lightSources: [], obstructionPolygons: [], fogPolygons: [], fogClearPolygons: [] } }
      : layerType === "effects"
        ? { effectsLayer: { id: layerId, name, visible, type: 3, effects: [] } }
        : { markerLayer: { id: layerId, name, visible, type: 4, markers: [] } };
  let insertIndex: number;
  if (position === "bottom") {
    insertIndex = 0;
  } else if (position === "top") {
    insertIndex = scene.layers.length;
  } else {
    const relativeIndex = scene.layers.findIndex((candidate) => layerIdOf(candidate) === input.relativeLayerId);
    if (relativeIndex < 0) throw new Error(`Unknown layer '${input.relativeLayerId}'`);
    insertIndex = position === "above" ? relativeIndex + 1 : relativeIndex;
  }
  const layers = [...scene.layers.slice(0, insertIndex), layer, ...scene.layers.slice(insertIndex)];
  const nextScene: V1Scene = { ...scene, version: scene.version + 1, layers };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId,
    layerIndex: insertIndex,
    visualOrder: layers.map(layerIdOf).reverse(),
  };
}

export async function updateCloudSceneLivePlay(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly active?: boolean;
  readonly visionRadius?: number;
  readonly resetExplored?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly livePlay: CloudSceneState["livePlay"];
}> {
  if (input.active === undefined && input.visionRadius === undefined && input.resetExplored === undefined) {
    throw new Error("Provide at least one of active, visionRadius, or resetExplored");
  }
  if (input.active !== undefined && typeof input.active !== "boolean") throw new Error("active must be a boolean");
  if (input.visionRadius !== undefined && (!Number.isFinite(input.visionRadius) || input.visionRadius <= 0 || input.visionRadius > 100)) {
    throw new Error("visionRadius must be greater than 0 and at most 100 grid units");
  }
  if (input.resetExplored !== undefined && typeof input.resetExplored !== "boolean") {
    throw new Error("resetExplored must be a boolean");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const current = projectLivePlayState(scene.livePlay);
  const next = {
    ...current,
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.visionRadius !== undefined ? { visionRadius: input.visionRadius } : {}),
    ...(input.resetExplored ? { explored: undefined } : {}),
  };
  const nextScene: V1Scene = {
    ...scene,
    version: scene.version + 1,
    livePlay: persistLivePlayState(next),
  };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  const state = await getCloudSceneState(input.store, input.userId, input.sceneKey);
  return { scene: state, livePlay: state.livePlay };
}

export async function addCloudSceneMarker(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly position: GridPointInput;
  readonly name?: string;
  readonly color?: RgbColorInput;
  readonly visionEnabled?: boolean;
  readonly layerId?: string;
  readonly index?: number;
  readonly id?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly markerIndex: number;
  readonly marker: CloudMarkerState;
}> {
  if (input.visionEnabled !== undefined && typeof input.visionEnabled !== "boolean") {
    throw new Error("visionEnabled must be a boolean");
  }
  const position = normalizePoint(input.position, "Marker position");
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureMarkerLayer(scene, input.layerId);
  const existing = ensured.layer.markers;
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const totalMarkers = scene.layers.reduce((count, layer) => count + (layer.markerLayer?.markers.length ?? 0), 0);
  const id = normalizeEntityId(input.id, collectSceneEntityIds(scene), "Marker");
  const name = input.name !== undefined ? normalizeMarkerName(input.name) : `Player ${totalMarkers + 1}`;
  const color = input.color !== undefined ? normalizeRgbColor(input.color, "Marker color") : markerPaletteColor(totalMarkers);
  const marker: V1Marker = {
    id,
    name,
    position,
    color: { r: color.r, g: color.g, b: color.b },
    visionEnabled: input.visionEnabled ?? true,
  };
  const updatedLayer: V1MarkerLayer = {
    ...ensured.layer,
    markers: [...existing.slice(0, insertionIndex), marker, ...existing.slice(insertionIndex)],
  };
  const nextScene = withVersionAndLayer(scene, ensured.scene, ensured.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    markerIndex: insertionIndex,
    marker: cloudMarkerState(marker, updatedLayer.id, insertionIndex),
  };
}

export async function updateCloudSceneMarker(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly layerId?: string;
  readonly markerIndex?: number;
  readonly markerId?: string;
  readonly name?: string;
  readonly position?: GridPointInput;
  readonly color?: RgbColorInput;
  readonly visionEnabled?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly markerIndex: number;
  readonly marker: CloudMarkerState;
}> {
  if (
    input.name === undefined &&
    input.position === undefined &&
    input.color === undefined &&
    input.visionEnabled === undefined
  ) {
    throw new Error("Provide at least one of name, position, color, or visionEnabled");
  }
  if (input.visionEnabled !== undefined && typeof input.visionEnabled !== "boolean") {
    throw new Error("visionEnabled must be a boolean");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const located = locateMarker(scene, input.markerId, input.markerIndex, input.layerId);
  const current = located.layer.markers[located.markerIndex]!;
  const currentColor = current.color ? { r: current.color.r, g: current.color.g, b: current.color.b } : markerPaletteColor(located.markerIndex);
  const color = input.color !== undefined ? normalizeRgbColor(input.color, "Marker color") : currentColor;
  const marker: V1Marker = {
    ...(current.id ? { id: current.id } : {}),
    name: input.name !== undefined ? normalizeMarkerName(input.name) : current.name ?? `Player ${located.markerIndex + 1}`,
    position: input.position !== undefined ? normalizePoint(input.position, "Marker position") : current.position ? copyVector(current.position) : { x: 0, y: 0 },
    color: { r: color.r, g: color.g, b: color.b },
    visionEnabled: input.visionEnabled !== undefined ? input.visionEnabled : current.visionEnabled !== false,
  };
  const updatedLayer: V1MarkerLayer = {
    ...located.layer,
    markers: located.layer.markers.map((candidate, index) => index === located.markerIndex ? marker : candidate),
  };
  const nextScene = withVersionAndLayer(scene, scene, located.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    markerIndex: located.markerIndex,
    marker: cloudMarkerState(marker, updatedLayer.id, located.markerIndex),
  };
}

export async function removeCloudSceneMarker(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly layerId?: string;
  readonly markerIndex?: number;
  readonly markerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedMarkerId: string | null;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const located = locateMarker(scene, input.markerId, input.markerIndex, input.layerId);
  const removed = located.layer.markers[located.markerIndex]!;
  const updatedLayer: V1MarkerLayer = {
    ...located.layer,
    markers: located.layer.markers.filter((_, index) => index !== located.markerIndex),
  };
  const nextScene = withVersionAndLayer(scene, scene, located.layerIndex, updatedLayer);
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: updatedLayer.id,
    removedMarkerId: removed.id ?? null,
  };
}

function ensureMarkerLayer(scene: V1Scene, requestedLayerId: string | undefined): {
  readonly scene: V1Scene;
  readonly layerIndex: number;
  readonly layer: V1MarkerLayer;
} {
  if (requestedLayerId !== undefined) {
    const layerIndex = scene.layers.findIndex((candidate) => candidate.markerLayer?.id === requestedLayerId);
    if (layerIndex < 0) throw new Error(`Unknown marker layer '${requestedLayerId}'`);
    return { scene, layerIndex, layer: scene.layers[layerIndex]!.markerLayer! };
  }
  const existingIndex = findLastLayerIndex(scene, (layer) => layer.markerLayer !== undefined);
  if (existingIndex >= 0) {
    return { scene, layerIndex: existingIndex, layer: scene.layers[existingIndex]!.markerLayer! };
  }
  const markers: V1MarkerLayer = {
    id: randomUUID(),
    name: "Players",
    visible: true,
    type: 4,
    markers: [],
  };
  return {
    scene: { ...scene, layers: [...scene.layers, { markerLayer: markers }] },
    layerIndex: scene.layers.length,
    layer: markers,
  };
}

function locateMarker(
  scene: V1Scene,
  markerId: string | undefined,
  markerIndex: number | undefined,
  requestedLayerId: string | undefined
): { readonly layerIndex: number; readonly layer: V1MarkerLayer; readonly markerIndex: number } {
  const layers = scene.layers.flatMap((layer, layerIndex) =>
    layer.markerLayer && (requestedLayerId === undefined || layer.markerLayer.id === requestedLayerId)
      ? [{ layerIndex, layer: layer.markerLayer }]
      : []
  );
  if (requestedLayerId !== undefined && layers.length === 0) {
    throw new Error(`Unknown marker layer '${requestedLayerId}'`);
  }
  for (const entry of layers) {
    if (markerId !== undefined) {
      const index = entry.layer.markers.findIndex((marker) => marker.id === markerId);
      if (index >= 0) return { layerIndex: entry.layerIndex, layer: entry.layer, markerIndex: index };
    } else if (markerIndex !== undefined) {
      if (markerIndex >= 0 && markerIndex < entry.layer.markers.length) {
        return { layerIndex: entry.layerIndex, layer: entry.layer, markerIndex };
      }
      if (requestedLayerId !== undefined) break;
    }
  }
  throw new Error(markerId !== undefined ? `Unknown marker '${markerId}'` : `Unknown marker '${markerIndex ?? -1}'`);
}

function normalizeMarkerName(value: string): string {
  return normalizeName(value, "Marker");
}

function cloudMarkerState(marker: V1Marker, layerId: string, index: number): CloudMarkerState {
  const color = marker.color ?? markerPaletteColor(index);
  return {
    index,
    id: marker.id ?? `marker-${index + 1}`,
    name: marker.name ?? `Player ${index + 1}`,
    position: { x: marker.position?.x ?? 0, y: marker.position?.y ?? 0 },
    color: { r: color.r, g: color.g, b: color.b },
    visionEnabled: marker.visionEnabled !== false,
  };
}

export async function updateCloudSceneLayer(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly layerId: string;
  readonly name?: string;
  readonly visible?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly name: string;
  readonly visible: boolean;
}> {
  if (input.name === undefined && input.visible === undefined) {
    throw new Error("Provide at least one of name or visible");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const located = locateLayer(scene, input.layerId);
  const current = located.layer;
  const currentName = layerNameOf(current);
  const currentVisible = layerVisibleOf(current);
  const name = input.name !== undefined ? normalizeName(input.name, "Layer") : currentName;
  const visible = input.visible ?? currentVisible;
  const updatedLayer = withLayerNameAndVisibility(current, name, visible);
  const nextScene: V1Scene = {
    ...scene,
    version: scene.version + 1,
    layers: scene.layers.map((layer, index) => index === located.index ? updatedLayer : layer),
  };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: input.layerId,
    name,
    visible,
  };
}

export async function moveCloudSceneLayer(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly layerId: string;
  readonly position: "top" | "bottom" | "above" | "below";
  readonly relativeLayerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly layerIndex: number;
  readonly visualOrder: readonly string[];
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  locateLayer(scene, input.layerId);
  if ((input.position === "above" || input.position === "below") && !input.relativeLayerId) {
    throw new Error(`relativeLayerId is required when position is '${input.position}'`);
  }
  if (input.relativeLayerId === input.layerId) {
    throw new Error("A layer cannot be moved relative to itself");
  }
  if (input.relativeLayerId !== undefined) locateLayer(scene, input.relativeLayerId);
  const remaining = scene.layers.filter((layer) => layerIdOf(layer) !== input.layerId);
  const moving = scene.layers.find((layer) => layerIdOf(layer) === input.layerId)!;
  let insertIndex: number;
  if (input.position === "top") {
    insertIndex = remaining.length;
  } else if (input.position === "bottom") {
    insertIndex = 0;
  } else {
    const relativeIndex = remaining.findIndex((layer) => layerIdOf(layer) === input.relativeLayerId);
    if (relativeIndex < 0) throw new Error(`Unknown layer '${input.relativeLayerId}'`);
    insertIndex = input.position === "above" ? relativeIndex + 1 : relativeIndex;
  }
  const layers = [...remaining.slice(0, insertIndex), moving, ...remaining.slice(insertIndex)];
  const nextScene: V1Scene = { ...scene, version: scene.version + 1, layers };
  await persistCloudSceneMutation(input.store, input.userId, manifest, nextScene, sceneEntry.assetVisibility, []);
  return {
    scene: await getCloudSceneState(input.store, input.userId, input.sceneKey),
    layerId: input.layerId,
    layerIndex: insertIndex,
    visualOrder: layers.map(layerIdOf).reverse(),
  };
}

function locateLayer(scene: V1Scene, layerId: string): { readonly index: number; readonly layer: V1Layer } {
  const index = scene.layers.findIndex((layer) => layerIdOf(layer) === layerId);
  if (index < 0) throw new Error(`Unknown layer '${layerId}'`);
  return { index, layer: scene.layers[index]! };
}

function layerIdOf(layer: V1Layer): string {
  return layer.assetLayer?.id ?? layer.fogLayer?.id ?? layer.effectsLayer?.id ?? layer.markerLayer?.id ?? "";
}

function layerNameOf(layer: V1Layer): string {
  return layer.assetLayer?.name ?? layer.fogLayer?.name ?? layer.effectsLayer?.name ?? layer.markerLayer?.name ?? "Layer";
}

function layerVisibleOf(layer: V1Layer): boolean {
  return layer.assetLayer?.visible ?? layer.fogLayer?.visible ?? layer.effectsLayer?.visible ?? layer.markerLayer?.visible ?? true;
}

function withLayerNameAndVisibility(layer: V1Layer, name: string, visible: boolean): V1Layer {
  if (layer.assetLayer) return { assetLayer: { ...layer.assetLayer, name, visible } };
  if (layer.fogLayer) return { fogLayer: { ...layer.fogLayer, name, visible } };
  if (layer.effectsLayer) return { effectsLayer: { ...layer.effectsLayer, name, visible } };
  if (layer.markerLayer) return { markerLayer: { ...layer.markerLayer, name, visible } };
  throw new Error("Unsupported layer");
}

export type SceneBatchOperation =
  | {
      readonly op: "add_fog_polygon";
      readonly collection: FogPolygonCollection;
      readonly vertices: readonly GridPointInput[];
      readonly visibleOnTable?: boolean;
      readonly layerId?: string;
      readonly index?: number;
      readonly id?: string;
      readonly name?: string;
    }
  | {
      readonly op: "update_fog_polygon";
      readonly collection: FogPolygonCollection;
      readonly polygonIndex?: number;
      readonly polygonId?: string;
      readonly layerId?: string;
      readonly vertices?: readonly GridPointInput[];
      readonly visibleOnTable?: boolean;
      readonly name?: string;
    }
  | {
      readonly op: "remove_fog_polygon";
      readonly collection: FogPolygonCollection;
      readonly polygonIndex?: number;
      readonly polygonId?: string;
      readonly layerId?: string;
    }
  | {
      readonly op: "add_wall";
      readonly vertices: readonly GridPointInput[];
      readonly visibleOnTable?: boolean;
      readonly kind?: ObstructionKind;
      readonly open?: boolean;
      readonly layerId?: string;
      readonly index?: number;
      readonly id?: string;
      readonly name?: string;
    }
  | {
      readonly op: "update_wall";
      readonly wallIndex?: number;
      readonly wallId?: string;
      readonly layerId?: string;
      readonly vertices?: readonly GridPointInput[];
      readonly visibleOnTable?: boolean;
      readonly name?: string;
      readonly kind?: ObstructionKind;
      readonly open?: boolean;
    }
  | {
      readonly op: "remove_wall";
      readonly wallIndex?: number;
      readonly wallId?: string;
      readonly layerId?: string;
    }
  | ({
      readonly op: "add_light";
      readonly layerId?: string;
      readonly index?: number;
      readonly id?: string;
      readonly name?: string;
    } & LightInput)
  | {
      readonly op: "update_light";
      readonly lightIndex?: number;
      readonly lightId?: string;
      readonly layerId?: string;
      readonly position?: GridPointInput;
      readonly brightLightDistance?: number;
      readonly dimLightDistance?: number;
      readonly color?: RgbaColorInput;
      readonly name?: string;
    }
  | {
      readonly op: "remove_light";
      readonly lightIndex?: number;
      readonly lightId?: string;
      readonly layerId?: string;
    }
  | ({
      readonly op: "add_effect";
      readonly layerId?: string;
      readonly index?: number;
    } & EffectInput)
  | ({
      readonly op: "update_effect";
      readonly effectId: string;
      readonly layerId?: string;
    } & UpdateEffectInput)
  | {
      readonly op: "remove_effect";
      readonly effectId: string;
      readonly layerId?: string;
    }
  | {
      readonly op: "update_scene_asset";
      readonly assetId: string;
      readonly x?: number;
      readonly y?: number;
      readonly width?: number;
      readonly height?: number;
      readonly rotation?: number;
      readonly visible?: boolean;
    }
  | { readonly op: "remove_scene_asset"; readonly assetId: string }
  | {
      readonly op: "update_layer";
      readonly layerId: string;
      readonly name?: string;
      readonly visible?: boolean;
    }
  | {
      readonly op: "move_layer";
      readonly layerId: string;
      readonly position: "top" | "bottom" | "above" | "below";
      readonly relativeLayerId?: string;
    }
  | {
      readonly op: "update_scene_environment";
      readonly gridColor?: RgbColorInput | null;
      readonly gridOpacity?: number;
      readonly ambientColor?: RgbColorInput;
      readonly ambientIntensity?: number;
    }
  | {
      readonly op: "add_marker";
      readonly position: GridPointInput;
      readonly name?: string;
      readonly color?: RgbColorInput;
      readonly visionEnabled?: boolean;
      readonly layerId?: string;
      readonly index?: number;
      readonly id?: string;
    }
  | {
      readonly op: "update_marker";
      readonly layerId?: string;
      readonly markerIndex?: number;
      readonly markerId?: string;
      readonly name?: string;
      readonly position?: GridPointInput;
      readonly color?: RgbColorInput;
      readonly visionEnabled?: boolean;
    }
  | {
      readonly op: "remove_marker";
      readonly layerId?: string;
      readonly markerIndex?: number;
      readonly markerId?: string;
    }
  | {
      readonly op: "update_live_play";
      readonly active?: boolean;
      readonly visionRadius?: number;
      readonly resetExplored?: boolean;
    }
  | {
      readonly op: "update_scene_config";
      readonly name?: string;
      readonly displayGrid?: boolean;
      readonly gridOffset?: GridPointInput;
      readonly gridScale?: number;
    }
  | {
      readonly op: "add_layer";
      readonly type: "assets" | "fog" | "effects" | "markers";
      readonly name?: string;
      readonly visible?: boolean;
      readonly position?: "top" | "bottom" | "above" | "below";
      readonly relativeLayerId?: string;
    };

export class SceneOperationError extends Error {
  constructor(
    readonly index: number,
    readonly operation: string,
    readonly operationResults: readonly unknown[],
    message: string
  ) {
    super(`Operation ${index} (${operation}) failed: ${message}`);
    this.name = "SceneOperationError";
  }
}

export async function applyCloudSceneOperations(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly operations: readonly SceneBatchOperation[];
  readonly expectedVersion?: number;
  readonly dryRun?: boolean;
  readonly includeScene?: boolean;
  readonly idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  const { store, userId, sceneKey, operations } = input;
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error("Provide at least one operation");
  }
  const dryRun = input.dryRun ?? false;
  const idempotencyKey = input.idempotencyKey?.trim();
  if (idempotencyKey !== undefined && (idempotencyKey.length === 0 || idempotencyKey.length > 200)) {
    throw new Error("idempotencyKey must be 1-200 characters");
  }
  const idempotencyPath = idempotencyKey
    ? mcpIdempotencyPath(userId, createHash("sha256").update(`${sceneKey}:${idempotencyKey}`).digest("hex"))
    : null;
  if (idempotencyPath && !dryRun) {
    const stored = await store.getJson<Record<string, unknown>>(idempotencyPath);
    if (stored) {
      return {
        ...stored,
        replayed: true,
        ...(input.includeScene ? { scene: await getCloudSceneState(store, userId, sceneKey) } : {}),
      };
    }
  }
  const loaded = await loadCloudScene(store, userId, sceneKey);
  const { manifest: initialManifest, scene: initialScene } = loaded;
  const campaignId = initialManifest.campaign.id;
  if (input.expectedVersion !== undefined) {
    if (!Number.isInteger(input.expectedVersion)) throw new Error("expectedVersion must be an integer");
    if (input.expectedVersion !== initialScene.version) {
      throw new Error(
        `Scene version conflict: expected ${input.expectedVersion}, but current version is ${initialScene.version}. Reload get_scene and retry.`
      );
    }
  }
  const initialSceneBytes = loaded.sceneBytes;
  if (!initialSceneBytes) throw new Error("This scene is not stored in the cloud");

  const transaction = new BatchSceneTransaction(userId, sceneKey, loaded);
  const transactionStore = new BatchSceneTransactionStore(store, transaction);
  const results: Record<string, unknown>[] = [];
  for (const [index, operation] of operations.entries()) {
    try {
      const { scene, result } = await applyBatchOperation({
        store: transactionStore,
        userId,
        sceneKey,
        operation,
      });
      results.push({
        index,
        op: operation.op,
        ok: true,
        version: scene.version,
        ...result,
      });
    } catch (error) {
      throw new SceneOperationError(
        index,
        operation.op,
        results,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  const finalLoaded = transaction.current();
  const finalScene = finalLoaded.scene;
  const finalBytes = encodeV1Scene(finalScene);
  const finalManifest = {
    ...finalLoaded.manifest,
    updatedAt: new Date().toISOString(),
    scenes: finalLoaded.manifest.scenes.map((entry) => entry.key === finalScene.id
      ? { ...entry, size: finalBytes.byteLength }
      : entry),
  };
  const finalSceneEntry = finalManifest.scenes.find((entry) => entry.key === finalScene.id);
  if (!finalSceneEntry) throw new Error("This scene is not stored in the cloud");
  if (!dryRun) {
    const changesAssetLibrary = operations.some((operation) => operation.op === "remove_scene_asset");
    await putUserCloudScene(store, userId, campaignId, finalScene.id, finalBytes, { preserveStrippedMetadata: false });
    try {
      await saveUserCloudCampaignManifest(store, userId, campaignId, finalManifest, {
        expectedUpdatedAt: initialManifest.updatedAt,
        verifyBlobPaths: changesAssetLibrary,
      });
    } catch (error) {
      await putUserCloudScene(store, userId, campaignId, finalScene.id, initialSceneBytes, { preserveStrippedMetadata: false }).catch(() => undefined);
      throw error;
    }
  }
  const response: Record<string, unknown> = {
    ok: true,
    dryRun,
    sceneKey,
    previousVersion: initialScene.version,
    version: finalScene.version,
    operationCount: operations.length,
    results,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(input.includeScene ? { scene: buildCloudSceneState(finalManifest, finalSceneEntry, finalScene) } : {}),
  };
  if (idempotencyPath && !dryRun) {
    const storedResponse = { ...response };
    delete storedResponse.scene;
    await store.putBytes(
      idempotencyPath,
      new TextEncoder().encode(JSON.stringify(storedResponse)),
      "application/json",
      { ttlDays: 1 }
    );
  }
  return response;
}

async function applyBatchOperation(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly operation: SceneBatchOperation;
}): Promise<{ readonly scene: CloudSceneState; readonly result: Record<string, unknown> }> {
  const { store, userId, sceneKey, operation } = input;
  const base = { store, userId, sceneKey };
  switch (operation.op) {
    case "add_fog_polygon":
      return reducerResult(await addCloudSceneFogPolygon({
        ...base,
        collection: operation.collection,
        vertices: operation.vertices,
        visibleOnTable: operation.visibleOnTable,
        layerId: operation.layerId,
        index: operation.index,
        id: operation.id,
        name: operation.name,
      }));
    case "update_fog_polygon":
      return reducerResult(await updateCloudSceneFogPolygon({
        ...base,
        collection: operation.collection,
        polygonIndex: operation.polygonIndex,
        polygonId: operation.polygonId,
        layerId: operation.layerId,
        vertices: operation.vertices,
        visibleOnTable: operation.visibleOnTable,
        name: operation.name,
      }));
    case "remove_fog_polygon":
      return reducerResult(await removeCloudSceneFogPolygon({
        ...base,
        collection: operation.collection,
        polygonIndex: operation.polygonIndex,
        polygonId: operation.polygonId,
        layerId: operation.layerId,
      }));
    case "add_wall":
      return reducerResult(await addCloudSceneWall({
        ...base,
        vertices: operation.vertices,
        visibleOnTable: operation.visibleOnTable,
        kind: operation.kind,
        open: operation.open,
        layerId: operation.layerId,
        index: operation.index,
        id: operation.id,
        name: operation.name,
      }));
    case "update_wall":
      return reducerResult(await updateCloudSceneWall({
        ...base,
        wallIndex: operation.wallIndex,
        wallId: operation.wallId,
        layerId: operation.layerId,
        vertices: operation.vertices,
        visibleOnTable: operation.visibleOnTable,
        name: operation.name,
        kind: operation.kind,
        open: operation.open,
      }));
    case "remove_wall":
      return reducerResult(await removeCloudSceneWall({
        ...base,
        wallIndex: operation.wallIndex,
        wallId: operation.wallId,
        layerId: operation.layerId,
      }));
    case "add_light":
      return reducerResult(await addCloudSceneLight({
        ...base,
        light: {
          position: operation.position,
          brightLightDistance: operation.brightLightDistance,
          dimLightDistance: operation.dimLightDistance,
          color: operation.color,
        },
        layerId: operation.layerId,
        index: operation.index,
        id: operation.id,
        name: operation.name,
      }));
    case "update_light":
      return reducerResult(await updateCloudSceneLight({
        ...base,
        lightIndex: operation.lightIndex,
        lightId: operation.lightId,
        layerId: operation.layerId,
        position: operation.position,
        brightLightDistance: operation.brightLightDistance,
        dimLightDistance: operation.dimLightDistance,
        color: operation.color,
        name: operation.name,
      }));
    case "remove_light":
      return reducerResult(await removeCloudSceneLight({
        ...base,
        lightIndex: operation.lightIndex,
        lightId: operation.lightId,
        layerId: operation.layerId,
      }));
    case "add_effect":
      return reducerResult(await addCloudSceneEffect({
        ...base,
        layerId: operation.layerId,
        index: operation.index,
        effect: {
          kind: operation.kind,
          vertices: operation.vertices,
          name: operation.name,
          visible: operation.visible,
          color: operation.color,
          opacity: operation.opacity,
          seed: operation.seed,
          density: operation.density,
          speed: operation.speed,
          dropSize: operation.dropSize,
          particleSize: operation.particleSize,
          coverage: operation.coverage,
          bubbles: operation.bubbles,
          crust: operation.crust,
          minTemperature: operation.minTemperature,
          maxTemperature: operation.maxTemperature,
          frost: operation.frost,
          growth: operation.growth,
          swirl: operation.swirl,
          eyeSize: operation.eyeSize,
          clockwise: operation.clockwise,
          position: operation.position,
          radius: operation.radius,
          rim: operation.rim,
          scale: operation.scale,
          turbulence: operation.turbulence,
          width: operation.width,
          intensity: operation.intensity,
        },
      }));
    case "update_effect":
      return reducerResult(await updateCloudSceneEffect({
        ...base,
        effectId: operation.effectId,
        layerId: operation.layerId,
        update: {
          vertices: operation.vertices,
          name: operation.name,
          visible: operation.visible,
          color: operation.color,
          opacity: operation.opacity,
          seed: operation.seed,
          density: operation.density,
          speed: operation.speed,
          dropSize: operation.dropSize,
          particleSize: operation.particleSize,
          coverage: operation.coverage,
          bubbles: operation.bubbles,
          crust: operation.crust,
          minTemperature: operation.minTemperature,
          maxTemperature: operation.maxTemperature,
          frost: operation.frost,
          growth: operation.growth,
          swirl: operation.swirl,
          eyeSize: operation.eyeSize,
          clockwise: operation.clockwise,
          position: operation.position,
          radius: operation.radius,
          rim: operation.rim,
          scale: operation.scale,
          turbulence: operation.turbulence,
          width: operation.width,
          intensity: operation.intensity,
        },
      }));
    case "remove_effect":
      return reducerResult(await removeCloudSceneEffect({
        ...base,
        effectId: operation.effectId,
        layerId: operation.layerId,
      }));
    case "update_scene_asset":
      return reducerResult(await updateCloudSceneAssetTransform({
        ...base,
        assetId: operation.assetId,
        x: operation.x,
        y: operation.y,
        width: operation.width,
        height: operation.height,
        rotation: operation.rotation,
        visible: operation.visible,
      }));
    case "remove_scene_asset":
      return reducerResult(await removeCloudSceneAsset({ ...base, assetId: operation.assetId }));
    case "update_layer":
      return reducerResult(await updateCloudSceneLayer({
        ...base,
        layerId: operation.layerId,
        name: operation.name,
        visible: operation.visible,
      }));
    case "move_layer":
      return reducerResult(await moveCloudSceneLayer({
        ...base,
        layerId: operation.layerId,
        position: operation.position,
        relativeLayerId: operation.relativeLayerId,
      }));
    case "update_scene_environment":
      return reducerResult(await updateCloudSceneEnvironment({
        ...base,
        gridColor: operation.gridColor,
        gridOpacity: operation.gridOpacity,
        ambientColor: operation.ambientColor,
        ambientIntensity: operation.ambientIntensity,
      }));
    case "add_marker":
      return reducerResult(await addCloudSceneMarker({
        ...base,
        position: operation.position,
        name: operation.name,
        color: operation.color,
        visionEnabled: operation.visionEnabled,
        layerId: operation.layerId,
        index: operation.index,
        id: operation.id,
      }));
    case "update_marker":
      return reducerResult(await updateCloudSceneMarker({
        ...base,
        layerId: operation.layerId,
        markerIndex: operation.markerIndex,
        markerId: operation.markerId,
        name: operation.name,
        position: operation.position,
        color: operation.color,
        visionEnabled: operation.visionEnabled,
      }));
    case "remove_marker":
      return reducerResult(await removeCloudSceneMarker({
        ...base,
        layerId: operation.layerId,
        markerIndex: operation.markerIndex,
        markerId: operation.markerId,
      }));
    case "update_live_play":
      return reducerResult(await updateCloudSceneLivePlay({
        ...base,
        active: operation.active,
        visionRadius: operation.visionRadius,
        resetExplored: operation.resetExplored,
      }));
    case "update_scene_config":
      return reducerResult(await updateCloudSceneConfig({
        ...base,
        name: operation.name,
        displayGrid: operation.displayGrid,
        gridOffset: operation.gridOffset,
        gridScale: operation.gridScale,
      }));
    case "add_layer":
      return reducerResult(await addCloudSceneLayer({
        ...base,
        type: operation.type,
        name: operation.name,
        visible: operation.visible,
        position: operation.position,
        relativeLayerId: operation.relativeLayerId,
      }));
  }
}

function reducerResult<T extends { readonly scene: CloudSceneState }>(value: T): {
  readonly scene: CloudSceneState;
  readonly result: Record<string, unknown>;
} {
  const { scene, ...result } = value;
  return { scene, result: result as Record<string, unknown> };
}

class BatchSceneTransaction implements CloudSceneTransaction {
  private state: LoadedCloudScene;

  constructor(
    readonly userId: string,
    readonly sceneKey: string,
    initial: LoadedCloudScene
  ) {
    this.state = initial;
  }

  load(): LoadedCloudScene {
    return this.state;
  }

  current(): LoadedCloudScene {
    return this.state;
  }

  persist(
    manifest: CloudCampaignManifest,
    scene: V1Scene,
    assetVisibility: Readonly<Record<string, boolean>> | undefined,
    newAssets: readonly CloudAssetEntry[],
    removedAssetIds: readonly string[]
  ): void {
    const existingEntry = manifest.scenes.find((entry) => entry.key === scene.id);
    if (!existingEntry) throw new Error("This scene is not stored in the cloud");
    const nextEntry = {
      key: scene.id,
      name: scene.name,
      version: scene.version,
      size: existingEntry.size,
      ...(assetVisibility ? { assetVisibility } : {}),
    };
    const removed = new Set(removedAssetIds);
    const nextManifest = {
      ...manifest,
      updatedAt: new Date().toISOString(),
      scenes: manifest.scenes.map((entry) => entry.key === scene.id ? nextEntry : entry),
      assets: [...manifest.assets.filter((asset) => !removed.has(asset.id)), ...newAssets],
    };
    this.state = { manifest: nextManifest, sceneEntry: nextEntry, scene };
  }
}

class BatchSceneTransactionStore implements CloudBlobStore {
  readonly [CLOUD_SCENE_TRANSACTION]: CloudSceneTransaction;

  constructor(
    private readonly base: CloudBlobStore,
    transaction: CloudSceneTransaction
  ) {
    this[CLOUD_SCENE_TRANSACTION] = transaction;
  }

  putBytes(pathname: string, bytes: Uint8Array, contentType: string, options?: { readonly ttlDays?: number }): Promise<void> {
    return this.base.putBytes(pathname, bytes, contentType, options);
  }

  putJson(pathname: string, value: unknown): Promise<void> {
    return this.base.putJson(pathname, value);
  }

  getBytes(pathname: string, options?: { readonly cache?: boolean }): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> {
    return this.base.getBytes(pathname, options);
  }

  getJson<T>(pathname: string): Promise<T | null> {
    return this.base.getJson<T>(pathname);
  }

  list(prefix: string) {
    return this.base.list(prefix);
  }

  delete(pathnames: readonly string[]): Promise<void> {
    return this.base.delete(pathnames);
  }
}

function findLastLayerIndex(scene: V1Scene, predicate: (layer: V1Layer) => boolean): number {
  for (let index = scene.layers.length - 1; index >= 0; index -= 1) {
    if (predicate(scene.layers[index]!)) return index;
  }
  return -1;
}

function ensureFogLayer(scene: V1Scene, requestedLayerId: string | undefined): {
  readonly scene: V1Scene;
  readonly layerIndex: number;
  readonly layer: V1FogLayer;
} {
  if (requestedLayerId !== undefined) {
    const layerIndex = scene.layers.findIndex((candidate) => candidate.fogLayer?.id === requestedLayerId);
    if (layerIndex < 0) throw new Error(`Unknown fog layer '${requestedLayerId}'`);
    const layer = scene.layers[layerIndex]!.fogLayer!;
    return { scene, layerIndex, layer };
  }
  const existingIndex = findLastLayerIndex(scene, (layer) => layer.fogLayer !== undefined);
  if (existingIndex >= 0) {
    return { scene, layerIndex: existingIndex, layer: scene.layers[existingIndex]!.fogLayer! };
  }
  const fog: V1FogLayer = {
    id: randomUUID(),
    name: "Fog",
    visible: true,
    type: 1,
    lightSources: [],
    obstructionPolygons: [],
    fogPolygons: [],
    fogClearPolygons: [],
  };
  return {
    scene: { ...scene, layers: [...scene.layers, { fogLayer: fog }] },
    layerIndex: scene.layers.length,
    layer: fog,
  };
}

function ensureEffectsLayer(scene: V1Scene, requestedLayerId: string | undefined): {
  readonly scene: V1Scene;
  readonly layerIndex: number;
  readonly layer: V1EffectsLayer;
} {
  if (requestedLayerId !== undefined) {
    const layerIndex = scene.layers.findIndex((candidate) => candidate.effectsLayer?.id === requestedLayerId);
    if (layerIndex < 0) throw new Error(`Unknown effects layer '${requestedLayerId}'`);
    const layer = scene.layers[layerIndex]!.effectsLayer!;
    return { scene, layerIndex, layer };
  }
  const existingIndex = findLastLayerIndex(scene, (layer) => layer.effectsLayer !== undefined);
  if (existingIndex >= 0) {
    return { scene, layerIndex: existingIndex, layer: scene.layers[existingIndex]!.effectsLayer! };
  }
  const effects: V1EffectsLayer = {
    id: randomUUID(),
    name: "Effects",
    visible: true,
    type: 3,
    effects: [],
  };
  // New effects layers default beneath the lowest fog layer so fog occludes them
  // (fog-aware atmosphere by default). Move above fog layers for global weather.
  const firstFogIndex = scene.layers.findIndex((candidate) => candidate.fogLayer !== undefined);
  const insertIndex = firstFogIndex >= 0 ? firstFogIndex : scene.layers.length;
  return {
    scene: {
      ...scene,
      layers: [
        ...scene.layers.slice(0, insertIndex),
        { effectsLayer: effects },
        ...scene.layers.slice(insertIndex),
      ],
    },
    layerIndex: insertIndex,
    layer: effects,
  };
}

function locateEffect(scene: V1Scene, effectId: string, requestedLayerId: string | undefined): {
  readonly layerIndex: number;
  readonly layer: V1EffectsLayer;
  readonly effectIndex: number;
} | null {
  for (let layerIndex = 0; layerIndex < scene.layers.length; layerIndex += 1) {
    const layer = scene.layers[layerIndex]!.effectsLayer;
    if (!layer) continue;
    if (requestedLayerId !== undefined && layer.id !== requestedLayerId) continue;
    const effectIndex = layer.effects.findIndex((effect) => effectIdOf(effect) === effectId);
    if (effectIndex >= 0) return { layerIndex, layer, effectIndex };
  }
  if (requestedLayerId !== undefined) {
    const layerExists = scene.layers.some((candidate) => candidate.effectsLayer?.id === requestedLayerId);
    if (!layerExists) throw new Error(`Unknown effects layer '${requestedLayerId}'`);
  }
  return null;
}

function withVersionAndLayer(
  scene: V1Scene,
  baseScene: V1Scene,
  layerIndex: number,
  layer: V1Layer["fogLayer"] | V1Layer["effectsLayer"] | V1MarkerLayer
): V1Scene {
  const layers = baseScene.layers.map((candidate, index) => {
    if (index !== layerIndex) return candidate;
    if (!layer) return candidate;
    if ("effects" in layer) return { effectsLayer: layer };
    if ("markers" in layer) return { markerLayer: layer };
    return { fogLayer: layer as V1FogLayer };
  });
  return { ...baseScene, version: scene.version + 1, layers };
}

function normalizeNewLight(input: LightInput): V1LightSource {
  const bright = readNonNegative(input.brightLightDistance, 4, "brightLightDistance");
  const dim = readNonNegative(input.dimLightDistance, 8, "dimLightDistance");
  validateLightDistances(bright, dim);
  return {
    position: normalizePoint(input.position, "Light position"),
    brightLightDistance: bright,
    dimLightDistance: dim,
    color: input.color !== undefined
      ? normalizeRgbaColor(input.color, "Light color")
      : { r: 255, g: 255, b: 255, a: 255 },
  };
}

function validateLightDistances(bright: number, dim: number): void {
  if (!Number.isFinite(bright) || !Number.isFinite(dim) || bright < 0 || dim < 0) {
    throw new Error("Light distances must be non-negative finite numbers");
  }
  if (bright > dim) throw new Error("brightLightDistance cannot exceed dimLightDistance");
}

function lightStateFor(layerId: string, index: number, light: V1LightSource): CloudLightState {
  const bright = light.brightLightDistance;
  const dim = light.dimLightDistance;
  return {
    index,
    id: light.id ?? null,
    name: light.name ?? null,
    layerId,
    position: copyVector(light.position ?? { x: 0, y: 0 }),
    brightLightDistance: bright,
    dimLightDistance: dim,
    brightRadiusFeet: Math.round(bright * 5 * 10) / 10,
    dimRadiusFeet: Math.round(dim * 5 * 10) / 10,
    color: normalizeRgbaColor(light.color ?? { r: 255, g: 255, b: 255, a: 255 }, "Light color"),
  };
}

function normalizeNewEffect(input: EffectInput): V1Effect {
  const kind = normalizeEffectKind(input.kind);
  if (!kind) throw new Error(`Unsupported effect kind '${String(input.kind)}'`);
  validateEffectParamKeys(input, kind);
  const aliasDefaults = kind === "rain" ? precipitationAliasDefaults(input.kind) : undefined;
  const defaults = aliasDefaults ? { ...EFFECT_DEFAULTS[kind], ...aliasDefaults } : EFFECT_DEFAULTS[kind];
  const id = randomUUID();
  const name = normalizeName(input.name ?? defaults.name, "Effect");
  const seed = input.seed !== undefined ? validateSeed(input.seed) : randomBytes(4).readUInt32BE(0);
  const color = input.color !== undefined ? normalizeRgbColor(input.color, "Effect color") : { ...defaults.color };
  const opacity = readRange(input.opacity, defaults.opacity, 0, 1, "opacity");
  const commonBase = {
    id,
    name,
    visible: input.visible ?? true,
    seed,
    color,
    opacity,
  };
  if (kind === "portal") {
    return {
      portal: {
        ...commonBase,
        position: normalizePoint(input.position, "Portal position"),
        radius: readRange(input.radius, 2.5, 0.5, 20, "radius"),
        swirl: readRange(input.swirl, defaults.swirl ?? 0.7, 0, 1, "swirl"),
        rim: readRange(input.rim, defaults.rim ?? 0.55, 0, 1, "rim"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.6, 0, 1, "turbulence"),
      },
    };
  }
  const vertices = kind === "wall-of-fire"
    ? normalizeOpenPath(input.vertices ?? [], "Wall of Fire path", true)
    : kind === "arc-lightning"
      ? normalizeOpenPath(input.vertices ?? [], "Arc Lightning path", true)
      : normalizeClosedPolygon(input.vertices ?? [], "Effect polygon");
  const common = {
    ...commonBase,
    vertices,
  };
  if (kind === "rain") {
    return {
      rain: {
        ...common,
        density: readRange(input.density, defaults.density ?? 3.5, 0.1, 8, "density"),
        speed: readRange(input.speed, defaults.speed, 0.5, 24, "speed"),
        dropSize: readRange(input.dropSize, defaults.dropSize ?? 0.3, 0.05, 2, "dropSize"),
      },
    };
  }
  if (kind === "embers") {
    return {
      embers: {
        ...common,
        density: readRange(input.density, defaults.density ?? 1.6, 0.1, 6, "density"),
        speed: readRange(input.speed, defaults.speed, 0.25, 4, "speed"),
        particleSize: readRange(input.particleSize, defaults.particleSize ?? 0.12, 0.03, 0.5, "particleSize"),
      },
    };
  }
  if (kind === "fireflies") {
    return {
      fireflies: {
        ...common,
        density: readRange(input.density, defaults.density ?? 0.35, 0.1, 6, "density"),
        speed: readRange(input.speed, defaults.speed, 0.25, 4, "speed"),
        particleSize: readRange(input.particleSize, defaults.particleSize ?? 0.09, 0.03, 0.5, "particleSize"),
      },
    };
  }
  if (kind === "cloud") {
    return {
      cloud: {
        ...common,
        coverage: readRange(input.coverage, defaults.coverage ?? 0.58, 0, 1, "coverage"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 3, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.65, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "acid-pool") {
    return {
      acidPool: {
        ...common,
        bubbles: readRange(input.bubbles, defaults.bubbles ?? 0.6, 0, 1, "bubbles"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.4, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.72, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "lava-pool") {
    const minTemperature = readRange(input.minTemperature, defaults.minTemperature ?? 400, 400, 10000, "minTemperature");
    const maxTemperature = readRange(input.maxTemperature, defaults.maxTemperature ?? 6000, 400, 10000, "maxTemperature");
    if (minTemperature >= maxTemperature) throw new Error("minTemperature must be less than maxTemperature");
    return {
      lavaPool: {
        ...common,
        crust: readRange(input.crust, defaults.crust ?? 0.58, 0, 1, "crust"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.6, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.65, 0, 1, "turbulence"),
        minTemperature,
        maxTemperature,
      },
    };
  }
  if (kind === "ice-field") {
    return {
      iceField: {
        ...common,
        frost: readRange(input.frost, defaults.frost ?? 0.55, 0, 1, "frost"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.8, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.58, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "creeping-vines") {
    return {
      creepingVines: {
        ...common,
        growth: readRange(input.growth, defaults.growth ?? 0.65, 0, 1, "growth"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.4, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.68, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "underwater-caustics") {
    return {
      underwaterCaustics: {
        ...common,
        intensity: readRange(input.intensity, defaults.intensity ?? 0.72, 0, 1, "intensity"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 3.2, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.62, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "vortex") {
    return {
      vortex: {
        ...common,
        swirl: readRange(input.swirl, defaults.swirl ?? 0.65, 0, 1, "swirl"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        eyeSize: readRange(input.eyeSize, defaults.eyeSize ?? 0.16, 0, 0.7, "eyeSize"),
        clockwise: readBoolean(input.clockwise, defaults.clockwise ?? true, "clockwise"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.64, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "heat-shimmer") {
    return {
      heatShimmer: {
        ...common,
        intensity: readRange(input.intensity, defaults.intensity ?? 0.62, 0, 1, "intensity"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.4, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.68, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "rgb-shift") {
    return {
      rgbShift: {
        ...common,
        intensity: readRange(input.intensity, defaults.intensity ?? 0.74, 0, 1, "intensity"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.2, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.74, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "arc-lightning") {
    return {
      arcLightning: {
        ...common,
        width: readRange(input.width, defaults.width ?? 1.6, 0.1, 6, "width"),
        intensity: readRange(input.intensity, defaults.intensity ?? 0.88, 0, 1, "intensity"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 3.2, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.68, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "spider-webs") {
    return {
      spiderWebs: {
        ...common,
        coverage: readRange(input.coverage, defaults.coverage ?? 0.72, 0, 1, "coverage"),
        speed: readRange(input.speed, defaults.speed, 0.02, 2.5, "speed"),
        scale: readRange(input.scale, defaults.scale ?? 2.6, 0.25, 12, "scale"),
        turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.42, 0, 1, "turbulence"),
      },
    };
  }
  return {
    wallOfFire: {
      ...common,
      width: readRange(input.width, defaults.width ?? 1.2, 0.1, 6, "width"),
      intensity: readRange(input.intensity, defaults.intensity ?? 0.86, 0, 1, "intensity"),
      speed: readRange(input.speed, defaults.speed, 0.5, 6, "speed"),
      turbulence: readRange(input.turbulence, defaults.turbulence ?? 0.78, 0, 1, "turbulence"),
    },
  };
}

function mergeEffect(current: V1Effect, update: UpdateEffectInput): V1Effect {
  const kind = effectKindOf(current);
  if (!kind) throw new Error("Stored effect has an unsupported kind");
  const existingPortal = current.portal;
  const currentBase = existingPortal ?? current.rain ?? current.embers ?? current.fireflies ?? current.cloud ?? current.acidPool ?? current.lavaPool ?? current.iceField ?? current.creepingVines ?? current.underwaterCaustics ?? current.heatShimmer ?? current.rgbShift ?? current.arcLightning ?? current.spiderWebs ?? current.vortex ?? current.wallOfFire;
  if (!currentBase) throw new Error("Stored effect is malformed");
  const defaults = EFFECT_DEFAULTS[kind];
  const id = currentBase.id;
  const name = update.name !== undefined ? normalizeName(update.name, "Effect") : currentBase.name;
  const visible = update.visible ?? currentBase.visible;
  const seed = update.seed !== undefined ? validateSeed(update.seed) : currentBase.seed;
  const color = update.color !== undefined ? normalizeRgbColor(update.color, "Effect color") : {
    r: currentBase.color?.r ?? defaults.color.r,
    g: currentBase.color?.g ?? defaults.color.g,
    b: currentBase.color?.b ?? defaults.color.b,
  };
  const opacity = readRange(update.opacity, currentBase.opacity, 0, 1, "opacity");
  const commonBase = { id, name, visible, seed, color, opacity };
  if (kind === "portal") {
    const existing = current.portal!;
    return {
      portal: {
        ...commonBase,
        position: update.position !== undefined ? normalizePoint(update.position, "Portal position") : copyVector(existing.position),
        radius: readRange(update.radius, existing.radius, 0.5, 20, "radius"),
        swirl: readRange(update.swirl, existing.swirl, 0, 1, "swirl"),
        rim: readRange(update.rim, existing.rim, 0, 1, "rim"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  const polygonBase = current.rain ?? current.embers ?? current.fireflies ?? current.cloud ?? current.acidPool ?? current.lavaPool ?? current.iceField ?? current.creepingVines ?? current.underwaterCaustics ?? current.heatShimmer ?? current.rgbShift ?? current.arcLightning ?? current.spiderWebs ?? current.vortex ?? current.wallOfFire;
  if (!polygonBase) throw new Error("Stored effect is malformed");
  const vertices = update.vertices !== undefined
    ? (kind === "wall-of-fire"
      ? normalizeOpenPath(update.vertices, "Wall of Fire path", true)
      : kind === "arc-lightning"
        ? normalizeOpenPath(update.vertices, "Arc Lightning path", true)
        : normalizeClosedPolygon(update.vertices, "Effect polygon"))
    : polygonBase.vertices.map(copyVector);
  const common = { ...commonBase, vertices };
  if (kind === "rain") {
    const existing = current.rain!;
    return {
      rain: {
        ...common,
        density: readRange(update.density, existing.density, 0.1, 8, "density"),
        speed: readRange(update.speed, existing.speed, 0.5, 24, "speed"),
        dropSize: readRange(update.dropSize, existing.dropSize, 0.05, 2, "dropSize"),
      },
    };
  }
  if (kind === "embers") {
    const existing = current.embers!;
    return {
      embers: {
        ...common,
        density: readRange(update.density, existing.density, 0.1, 6, "density"),
        speed: readRange(update.speed, existing.speed, 0.25, 4, "speed"),
        particleSize: readRange(update.particleSize, existing.particleSize, 0.03, 0.5, "particleSize"),
      },
    };
  }
  if (kind === "fireflies") {
    const existing = current.fireflies!;
    return {
      fireflies: {
        ...common,
        density: readRange(update.density, existing.density, 0.1, 6, "density"),
        speed: readRange(update.speed, existing.speed, 0.25, 4, "speed"),
        particleSize: readRange(update.particleSize, existing.particleSize, 0.03, 0.5, "particleSize"),
      },
    };
  }
  if (kind === "cloud") {
    const existing = current.cloud!;
    return {
      cloud: {
        ...common,
        coverage: readRange(update.coverage, existing.coverage, 0, 1, "coverage"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "acid-pool") {
    const existing = current.acidPool!;
    return {
      acidPool: {
        ...common,
        bubbles: readRange(update.bubbles, existing.bubbles, 0, 1, "bubbles"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "lava-pool") {
    const existing = current.lavaPool!;
    const minTemperature = readRange(update.minTemperature, existing.minTemperature, 400, 10000, "minTemperature");
    const maxTemperature = readRange(update.maxTemperature, existing.maxTemperature, 400, 10000, "maxTemperature");
    if (minTemperature >= maxTemperature) throw new Error("minTemperature must be less than maxTemperature");
    return {
      lavaPool: {
        ...common,
        crust: readRange(update.crust, existing.crust, 0, 1, "crust"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
        minTemperature,
        maxTemperature,
      },
    };
  }
  if (kind === "ice-field") {
    const existing = current.iceField!;
    return {
      iceField: {
        ...common,
        frost: readRange(update.frost, existing.frost, 0, 1, "frost"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "creeping-vines") {
    const existing = current.creepingVines!;
    return {
      creepingVines: {
        ...common,
        growth: readRange(update.growth, existing.growth, 0, 1, "growth"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "underwater-caustics") {
    const existing = current.underwaterCaustics!;
    return {
      underwaterCaustics: {
        ...common,
        intensity: readRange(update.intensity, existing.intensity, 0, 1, "intensity"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "heat-shimmer") {
    const existing = current.heatShimmer!;
    return {
      heatShimmer: {
        ...common,
        intensity: readRange(update.intensity, existing.intensity, 0, 1, "intensity"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "rgb-shift") {
    const existing = current.rgbShift!;
    return {
      rgbShift: {
        ...common,
        intensity: readRange(update.intensity, existing.intensity, 0, 1, "intensity"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "arc-lightning") {
    const existing = current.arcLightning!;
    return {
      arcLightning: {
        ...common,
        width: readRange(update.width, existing.width, 0.1, 6, "width"),
        intensity: readRange(update.intensity, existing.intensity, 0, 1, "intensity"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "spider-webs") {
    const existing = current.spiderWebs!;
    return {
      spiderWebs: {
        ...common,
        coverage: readRange(update.coverage, existing.coverage, 0, 1, "coverage"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        scale: readRange(update.scale, existing.scale, 0.25, 12, "scale"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  if (kind === "vortex") {
    const existing = current.vortex!;
    return {
      vortex: {
        ...common,
        swirl: readRange(update.swirl, existing.swirl, 0, 1, "swirl"),
        speed: readRange(update.speed, existing.speed, 0.02, 2.5, "speed"),
        eyeSize: readRange(update.eyeSize, existing.eyeSize, 0, 0.7, "eyeSize"),
        clockwise: readBoolean(update.clockwise, existing.clockwise, "clockwise"),
        turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
      },
    };
  }
  const existing = current.wallOfFire!;
  return {
    wallOfFire: {
      ...common,
      width: readRange(update.width, existing.width, 0.1, 6, "width"),
      intensity: readRange(update.intensity, existing.intensity, 0, 1, "intensity"),
      speed: readRange(update.speed, existing.speed, 0.5, 6, "speed"),
      turbulence: readRange(update.turbulence, existing.turbulence, 0, 1, "turbulence"),
    },
  };
}

function validateEffectParamKeys(input: UpdateEffectInput | EffectInput, kind: EffectKind): void {
  const allowed = new Set<string>(EFFECT_PARAMS[kind]);
  for (const key of ["density", "speed", "dropSize", "particleSize", "coverage", "bubbles", "crust", "minTemperature", "maxTemperature", "frost", "growth", "swirl", "eyeSize", "clockwise", "radius", "rim", "position", "scale", "turbulence", "width", "intensity"] as const) {
    if ((input as Record<string, unknown>)[key] !== undefined && !allowed.has(key)) {
      throw new Error(`${key} is not valid for ${kind} effects`);
    }
  }
}

function effectKindOf(effect: V1Effect): EffectKind | null {
  if (effect.rain) return "rain";
  if (effect.embers) return "embers";
  if (effect.fireflies) return "fireflies";
  if (effect.cloud) return "cloud";
  if (effect.acidPool) return "acid-pool";
  if (effect.lavaPool) return "lava-pool";
  if (effect.iceField) return "ice-field";
  if (effect.creepingVines) return "creeping-vines";
  if (effect.underwaterCaustics) return "underwater-caustics";
  if (effect.heatShimmer) return "heat-shimmer";
  if (effect.rgbShift) return "rgb-shift";
  if (effect.arcLightning) return "arc-lightning";
  if (effect.spiderWebs) return "spider-webs";
  if (effect.vortex) return "vortex";
  if (effect.portal) return "portal";
  if (effect.wallOfFire) return "wall-of-fire";
  return null;
}

function effectIdOf(effect: V1Effect): string | null {
  return (effect.rain ?? effect.embers ?? effect.fireflies ?? effect.cloud ?? effect.acidPool ?? effect.lavaPool ?? effect.iceField ?? effect.creepingVines ?? effect.underwaterCaustics ?? effect.heatShimmer ?? effect.rgbShift ?? effect.arcLightning ?? effect.spiderWebs ?? effect.vortex ?? effect.portal ?? effect.wallOfFire)?.id ?? null;
}

function normalizedEffectKindKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function normalizeEffectKind(value: unknown): EffectKind | null {
  const normalized = normalizedEffectKindKey(value);
  if (!normalized) return null;
  if (isEffectKind(normalized)) return normalized;
  switch (normalized) {
    case "snow":
    case "snowfall":
    case "snow-fall":
    case "blizzard":
    case "sleet":
    case "freezing-rain":
    case "hail":
    case "hailstorm":
    case "drizzle":
    case "downpour":
    case "storm":
    case "rainfall":
    case "precipitation":
      return "rain";
    case "lava":
    case "lava-lake":
    case "magma":
    case "magma-pool":
      return "lava-pool";
    case "acid":
      return "acid-pool";
    case "ice":
      return "ice-field";
    case "vines":
    case "creeping-vine":
      return "creeping-vines";
    case "water":
    case "water-caustics":
    case "caustics":
      return "underwater-caustics";
    case "heat-haze":
    case "heat-distortion":
    case "mirage":
    case "thermal-haze":
    case "hot-air":
      return "heat-shimmer";
    case "lightning":
    case "lightning-arc":
    case "electric-arc":
    case "electricity":
    case "thunder":
    case "thunderbolt":
    case "lightning-storm":
    case "chain-lightning":
      return "arc-lightning";
    case "spider-web":
    case "spiderweb":
    case "spiderwebs":
    case "web":
    case "webs":
    case "cobweb":
    case "webbing":
      return "spider-webs";
    case "rgb-shift":
    case "rgb-split":
    case "chromatic":
    case "chromatic-aberration":
    case "chromatic-shift":
    case "color-aberration":
    case "color-shift":
    case "prism":
    case "prism-shift":
    case "red-green-blue":
      return "rgb-shift";
    case "fire-wall":
    case "firewall":
      return "wall-of-fire";
    case "firefly":
    case "fire-flies":
      return "fireflies";
    default:
      return null;
  }
}

function isEffectKind(value: unknown): value is EffectKind {
  return typeof value === "string" && (EFFECT_KINDS as readonly string[]).includes(value);
}

function findEffectState(state: CloudSceneState, layerId: string, effectId: string): CloudEffectState {
  for (const layer of state.layers) {
    if (layer.type !== "effects") continue;
    if (layer.id !== layerId) continue;
    const effect = layer.effects.find((candidate) => candidate.id === effectId);
    if (effect) return effect;
  }
  throw new Error(`Effect '${effectId}' was not found after updating`);
}

function normalizeClosedPolygon(vertices: readonly GridPointInput[], label: string): V1Vector[] {
  if (!Array.isArray(vertices)) throw new Error(`${label} vertices must be an array`);
  const points = vertices.map((vertex, index) => normalizePoint(vertex, `${label} vertex ${index}`));
  if (points.length > 1 && samePoint(points[0]!, points.at(-1)!)) points.pop();
  if (points.length < 3) throw new Error(`${label} requires at least three vertices`);
  return points;
}

function normalizeOpenPath(vertices: readonly GridPointInput[], label: string, requireNonZeroSegment: boolean): V1Vector[] {
  if (!Array.isArray(vertices)) throw new Error(`${label} vertices must be an array`);
  const points: V1Vector[] = [];
  for (const [index, vertex] of vertices.entries()) {
    const point = normalizePoint(vertex, `${label} vertex ${index}`);
    if (points.length > 0 && samePoint(points.at(-1)!, point)) continue;
    points.push(point);
  }
  if (points.length < 2) throw new Error(`${label} requires at least two distinct vertices`);
  if (requireNonZeroSegment && !points.slice(1).some((point, index) => !samePoint(point, points[index]!))) {
    throw new Error(`${label} requires at least one nonzero segment`);
  }
  return points;
}

function normalizePoint(value: GridPointInput | undefined, label: string): V1Vector {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must have x and y coordinates`);
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) throw new Error(`${label} must contain finite numbers`);
  return { x: roundValue(value.x), y: roundValue(value.y) };
}

function normalizeRgbColor(value: RgbColorInput, label: string): V1EffectColor {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must have r, g, and b channels`);
  for (const [key, channel] of [["r", value.r], ["g", value.g], ["b", value.b]] as const) {
    if (!Number.isInteger(channel) || channel < 0 || channel > 255) {
      throw new Error(`${label}.${key} must be an integer from 0 to 255`);
    }
  }
  return { r: value.r, g: value.g, b: value.b };
}

function normalizeRgbaColor(value: RgbaColorInput, label: string): V1Color {
  const rgb = normalizeRgbColor(value, label);
  const alpha = value.a ?? 255;
  if (!Number.isInteger(alpha) || alpha < 0 || alpha > 255) {
    throw new Error(`${label}.a must be an integer from 0 to 255`);
  }
  return { ...rgb, a: alpha };
}

function normalizeName(value: string, subject: string): string {
  if (typeof value !== "string") throw new Error(`${subject} name must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${subject} name is required`);
  if (trimmed.length > 120) throw new Error(`${subject} name must be 120 characters or fewer`);
  return trimmed;
}

function normalizeOptionalEntityName(value: string | undefined, subject: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${subject} name must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 120) throw new Error(`${subject} name must be 120 characters or fewer`);
  return trimmed;
}

function normalizeEntityId(value: string | undefined, existingIds: ReadonlySet<string>, subject: string): string {
  if (value === undefined) return randomUUID();
  if (typeof value !== "string") throw new Error(`${subject} id must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(trimmed)) {
    throw new Error(`${subject} id must be 1-128 letters, digits, '.', '_', ':', or '-' and start with a letter or digit`);
  }
  if (existingIds.has(trimmed)) throw new Error(`${subject} id '${trimmed}' is already used in this scene`);
  return trimmed;
}

function collectSceneEntityIds(scene: V1Scene): Set<string> {
  const ids = new Set<string>();
  for (const layer of scene.layers) {
    if (layer.fogLayer) {
      for (const polygon of [
        ...layer.fogLayer.fogPolygons,
        ...layer.fogLayer.fogClearPolygons,
        ...layer.fogLayer.obstructionPolygons,
      ]) {
        if (polygon.id) ids.add(polygon.id);
      }
      for (const light of layer.fogLayer.lightSources) {
        if (light.id) ids.add(light.id);
      }
    }
  }
  return ids;
}

function locateCollectionIndex(input: {
  readonly layerId: string;
  readonly index?: number;
  readonly id?: string;
  readonly label: string;
  readonly items: readonly { readonly id?: string }[];
}): number {
  if (input.id !== undefined) {
    const index = input.items.findIndex((item) => item.id === input.id);
    if (index < 0) throw new Error(`Unknown ${input.label} id '${input.id}' in layer '${input.layerId}'`);
    return index;
  }
  if (input.index === undefined) throw new Error(`Provide ${input.label}Id or ${input.label} index`);
  return requireCollectionIndex(input.index, input.items.length, input.label);
}

function validateSeed(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new Error("Effect seed must be an integer from 0 to 4294967295");
  return value;
}

function readBoolean(value: boolean | undefined, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function readFinite(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

function readNonNegative(value: number | undefined, fallback: number, label: string): number {
  const resolved = readFinite(value, fallback, label);
  if (resolved < 0) throw new Error(`${label} must be non-negative`);
  return resolved;
}

function readRange(value: number | undefined, fallback: number, minimum: number, maximum: number, label: string): number {
  const resolved = readFinite(value, fallback, label);
  if (resolved < minimum || resolved > maximum) {
    throw new Error(`${label} must be between ${minimum} and ${maximum}`);
  }
  return resolved;
}

function resolveInsertIndex(value: number | undefined, length: number): number {
  if (value === undefined) return length;
  if (!Number.isInteger(value)) throw new Error("index must be an integer");
  return Math.min(length, Math.max(0, value));
}

function requireCollectionIndex(value: number, length: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value >= length) {
    throw new Error(`Unknown ${label} index '${value}'; valid indexes are 0 to ${Math.max(0, length - 1)}`);
  }
  return value;
}

function copyVector(point: V1Vector): V1Vector {
  return { x: point.x, y: point.y };
}

function samePoint(left: V1Vector, right: V1Vector): boolean {
  return left.x === right.x && left.y === right.y;
}

function roundValue(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
