import { randomBytes, randomUUID } from "node:crypto";

import type {
  V1Color,
  V1Effect,
  V1EffectColor,
  V1EffectsLayer,
  V1FogLayer,
  V1Layer,
  V1LightSource,
  V1Polygon,
  V1Scene,
  V1Vector,
} from "../../persistence/v1/types";
import type { CloudBlobStore } from "./blob-store";
import {
  getCloudSceneState,
  loadCloudScene,
  persistCloudSceneMutation,
  type CloudEffectState,
  type CloudLightState,
  type CloudPolygonState,
  type CloudSceneState,
} from "./scene-editing";

export type FogPolygonCollection = "fog" | "clear";
export type EffectKind = "rain" | "embers" | "cloud" | "wall-of-fire";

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
  readonly kind: EffectKind;
  readonly vertices: readonly GridPointInput[];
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
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}

export interface UpdateEffectInput {
  readonly vertices?: readonly GridPointInput[];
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
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}

const EFFECT_PARAMS: Readonly<Record<EffectKind, readonly (keyof UpdateEffectInput)[]>> = {
  rain: ["density", "speed", "dropSize"],
  embers: ["density", "speed", "particleSize"],
  cloud: ["coverage", "speed", "scale", "turbulence"],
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
  readonly scale?: number;
  readonly turbulence?: number;
  readonly width?: number;
  readonly intensity?: number;
}>> = {
  rain: { name: "Rain", color: { r: 166, g: 211, b: 255 }, opacity: 0.2, density: 3.5, speed: 9, dropSize: 0.3 },
  embers: { name: "Embers", color: { r: 255, g: 113, b: 42 }, opacity: 0.78, density: 1.6, speed: 1.2, particleSize: 0.12 },
  cloud: { name: "Cloud", color: { r: 96, g: 101, b: 110 }, opacity: 0.64, coverage: 0.58, speed: 0.18, scale: 3, turbulence: 0.65 },
  "wall-of-fire": { name: "Wall of Fire", color: { r: 255, g: 91, b: 24 }, opacity: 0.9, width: 1.2, intensity: 0.86, speed: 1.3, turbulence: 0.78 },
};

export async function addCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly vertices: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
  readonly layerId?: string;
  readonly index?: number;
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
  const polygon: V1Polygon = {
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
    polygon: { index: insertionIndex, layerId: updatedLayer.id, vertices: vertices.map(copyVector), visibleOnTable: polygon.visibleOnTable },
  };
}

export async function updateCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex: number;
  readonly layerId?: string;
  readonly vertices?: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex: number;
  readonly polygon: CloudPolygonState;
}> {
  if (input.vertices === undefined && input.visibleOnTable === undefined) {
    throw new Error("Provide at least one of vertices or visibleOnTable");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const key = input.collection === "fog" ? "fogPolygons" : "fogClearPolygons";
  const existing = ensured.layer[key];
  const polygonIndex = requireCollectionIndex(input.polygonIndex, existing.length, input.collection === "fog" ? "fog polygon" : "clear-fog polygon");
  const current = existing[polygonIndex]!;
  const polygon: V1Polygon = {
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
    polygon: { index: polygonIndex, layerId: updatedLayer.id, vertices: polygon.verticies.map(copyVector), visibleOnTable: polygon.visibleOnTable },
  };
}

export async function removeCloudSceneFogPolygon(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly collection: FogPolygonCollection;
  readonly polygonIndex: number;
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
  const polygonIndex = requireCollectionIndex(input.polygonIndex, existing.length, input.collection === "fog" ? "fog polygon" : "clear-fog polygon");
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
  readonly layerId?: string;
  readonly index?: number;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly wallIndex: number;
  readonly wall: CloudPolygonState;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const vertices = normalizeOpenPath(input.vertices, "Wall", true);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const insertionIndex = resolveInsertIndex(input.index, existing.length);
  const wall: V1Polygon = {
    type: 2,
    verticies: vertices,
    visibleOnTable: input.visibleOnTable ?? true,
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
    wall: { index: insertionIndex, layerId: updatedLayer.id, vertices: vertices.map(copyVector), visibleOnTable: wall.visibleOnTable },
  };
}

export async function updateCloudSceneWall(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly wallIndex: number;
  readonly layerId?: string;
  readonly vertices?: readonly GridPointInput[];
  readonly visibleOnTable?: boolean;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly wallIndex: number;
  readonly wall: CloudPolygonState;
}> {
  if (input.vertices === undefined && input.visibleOnTable === undefined) {
    throw new Error("Provide at least one of vertices or visibleOnTable");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const wallIndex = requireCollectionIndex(input.wallIndex, existing.length, "wall");
  const current = existing[wallIndex]!;
  const wall: V1Polygon = {
    type: 2,
    verticies: input.vertices !== undefined ? normalizeOpenPath(input.vertices, "Wall", true) : current.verticies.map(copyVector),
    visibleOnTable: input.visibleOnTable ?? current.visibleOnTable,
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
    wall: { index: wallIndex, layerId: updatedLayer.id, vertices: wall.verticies.map(copyVector), visibleOnTable: wall.visibleOnTable },
  };
}

export async function removeCloudSceneWall(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly wallIndex: number;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedIndex: number;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.obstructionPolygons;
  const wallIndex = requireCollectionIndex(input.wallIndex, existing.length, "wall");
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
  const light = normalizeNewLight(input.light);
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
  readonly lightIndex: number;
  readonly layerId?: string;
  readonly position?: GridPointInput;
  readonly brightLightDistance?: number;
  readonly dimLightDistance?: number;
  readonly color?: RgbaColorInput;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly lightIndex: number;
  readonly light: CloudLightState;
}> {
  if (input.position === undefined && input.brightLightDistance === undefined
    && input.dimLightDistance === undefined && input.color === undefined) {
    throw new Error("Provide at least one of position, brightLightDistance, dimLightDistance, or color");
  }
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.lightSources;
  const lightIndex = requireCollectionIndex(input.lightIndex, existing.length, "light");
  const current = existing[lightIndex]!;
  const position = input.position !== undefined ? normalizePoint(input.position, "Light position") : copyVector(current.position ?? { x: 0, y: 0 });
  const bright = readFinite(input.brightLightDistance, current.brightLightDistance, "brightLightDistance");
  const dim = readFinite(input.dimLightDistance, current.dimLightDistance, "dimLightDistance");
  validateLightDistances(bright, dim);
  const color = input.color !== undefined
    ? normalizeRgbaColor(input.color, "Light color")
    : normalizeRgbaColor(current.color ?? { r: 255, g: 255, b: 255, a: 255 }, "Light color");
  const light: V1LightSource = {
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
  readonly lightIndex: number;
  readonly layerId?: string;
}): Promise<{
  readonly scene: CloudSceneState;
  readonly layerId: string;
  readonly removedIndex: number;
}> {
  const { manifest, sceneEntry, scene } = await loadCloudScene(input.store, input.userId, input.sceneKey);
  const ensured = ensureFogLayer(scene, input.layerId);
  const existing = ensured.layer.lightSources;
  const lightIndex = requireCollectionIndex(input.lightIndex, existing.length, "light");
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
  const existingIndex = scene.layers.findIndex((candidate) => candidate.fogLayer !== undefined);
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
  const existingIndex = scene.layers.findIndex((candidate) => candidate.effectsLayer !== undefined);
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
  return {
    scene: { ...scene, layers: [...scene.layers, { effectsLayer: effects }] },
    layerIndex: scene.layers.length,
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

function withVersionAndLayer(scene: V1Scene, baseScene: V1Scene, layerIndex: number, layer: V1Layer["fogLayer"] | V1Layer["effectsLayer"]): V1Scene {
  const layers = baseScene.layers.map((candidate, index) => {
    if (index !== layerIndex) return candidate;
    return layer && "effects" in layer ? { effectsLayer: layer } : { fogLayer: layer as V1FogLayer };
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
  const kind = input.kind;
  if (!isEffectKind(kind)) throw new Error(`Unsupported effect kind '${String(kind)}'`);
  validateEffectParamKeys(input, kind);
  const defaults = EFFECT_DEFAULTS[kind];
  const id = randomUUID();
  const name = normalizeName(input.name ?? defaults.name, "Effect");
  const seed = input.seed !== undefined ? validateSeed(input.seed) : randomBytes(4).readUInt32BE(0);
  const color = input.color !== undefined ? normalizeRgbColor(input.color, "Effect color") : { ...defaults.color };
  const opacity = readRange(input.opacity, defaults.opacity, 0, 1, "opacity");
  const vertices = kind === "wall-of-fire"
    ? normalizeOpenPath(input.vertices, "Wall of Fire path", true)
    : normalizeClosedPolygon(input.vertices, "Effect polygon");
  const common = {
    id,
    name,
    visible: input.visible ?? true,
    vertices,
    seed,
    color,
    opacity,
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
  const currentBase = current.rain ?? current.embers ?? current.cloud ?? current.wallOfFire;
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
  const vertices = update.vertices !== undefined
    ? (kind === "wall-of-fire"
      ? normalizeOpenPath(update.vertices, "Wall of Fire path", true)
      : normalizeClosedPolygon(update.vertices, "Effect polygon"))
    : currentBase.vertices.map(copyVector);
  const common = { id, name, visible, vertices, seed, color, opacity };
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
  for (const key of ["density", "speed", "dropSize", "particleSize", "coverage", "scale", "turbulence", "width", "intensity"] as const) {
    if ((input as Record<string, unknown>)[key] !== undefined && !allowed.has(key)) {
      throw new Error(`${key} is not valid for ${kind} effects`);
    }
  }
}

function effectKindOf(effect: V1Effect): EffectKind | null {
  if (effect.rain) return "rain";
  if (effect.embers) return "embers";
  if (effect.cloud) return "cloud";
  if (effect.wallOfFire) return "wall-of-fire";
  return null;
}

function effectIdOf(effect: V1Effect): string | null {
  return (effect.rain ?? effect.embers ?? effect.cloud ?? effect.wallOfFire)?.id ?? null;
}

function isEffectKind(value: unknown): value is EffectKind {
  return value === "rain" || value === "embers" || value === "cloud" || value === "wall-of-fire";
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

function validateSeed(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new Error("Effect seed must be an integer from 0 to 4294967295");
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
