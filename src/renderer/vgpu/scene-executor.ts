import { compute, draw, effect, frame, geometry, sampler, storage, target } from "vgpu";
import type { Compute, Draw, Effect, Geometry, Gpu, StorageBuffer, Target, TargetSignature, Texture } from "vgpu";
import { createParticleEmitter } from "../particles/particle-emitter";
import type { ParticleEmitter } from "../particles/particle-emitter";

import type { SceneEngineSnapshot } from "../../engine/scene-engine";
import { EXPLORED_CELLS_PER_GRID } from "../../engine/scene-document";
import type { ExploredMask, LivePlayState, SceneEffect, SceneLight } from "../../engine/scene-document";
import { advanceEffectTransitions, createInitialEffectTransitions, effectTransitionIntensity, hasEffectAnimationDemand, reconcileEffectTransitions } from "../effect-transitions";
import type { EffectTransitionEntry } from "../effect-transitions";
import { fogHandleVertices, obstructionGuideColor, obstructionGuideGroup, outlineCircle, outlineFogPolygons, outlinePolygon, outlineWallPolygons, polygonHandleVertices, tessellateFogPolygons, tessellatePolygon, wallSegmentVertices } from "../fog-geometry";
import { createFallbackImageUpload } from "../image-texture";
import type { MediaTextureUpload } from "../image-texture";
import { compileSceneLayerOperations, FOG_EDGE_SPREAD_GRID } from "../render-plan";
import type { RenderPlan, SceneLayerOperation } from "../render-plan";
import { effectRendererDefinition, isParticleEffect } from "../effect-renderer-definitions";
import type { AcidPoolEffectDefinition, AcidPoolSceneEffect, ArcLightningEffectDefinition, ArcLightningSceneEffect, CloudEffectDefinition, CloudSceneEffect, CreepingVinesEffectDefinition, CreepingVinesSceneEffect, EffectRendererDefinition, HeatShimmerSceneEffect, IceFieldEffectDefinition, IceFieldSceneEffect, LavaPoolEffectDefinition, LavaPoolSceneEffect, ParticleEffectDefinition, ParticleSceneEffect, PathEffectDefinition, PortalEffectDefinition, PortalSceneEffect, RgbShiftSceneEffect, BackgroundEffectDefinition, SpiderWebsEffectDefinition, SpiderWebsSceneEffect, UnderwaterCausticsEffectDefinition, UnderwaterCausticsSceneEffect, VortexEffectDefinition, VortexSceneEffect, WallOfFireSceneEffect } from "../effect-renderer-definitions";
import { buildOpenPathMesh, outlineOpenPath } from "../path-geometry";
import { compileEffectPerspective } from "../effect-perspective";
import { compileProjection, projectionUniforms } from "../projection";
import type { RenderView } from "../projection";
import type { SceneShaders } from "./scene-shaders";

export interface SceneExecutor {
  readonly lightFormat: "rgba16float";
  readonly sampleCount: 4;
  readonly estimatedTargetBytes: number;
  readonly effectResourceCount: number;
  readonly effectGeometryResourceCount: number;
  effectEmissionDiagnostics(time?: number): Promise<readonly EffectEmissionDiagnostic[]>;
  hasAnimationDemand(): boolean;
  prewarm(): Promise<void>;
  replaceAssets(snapshot: SceneEngineSnapshot, uploads: readonly MediaTextureUpload[]): Promise<void>;
  replaceFog(snapshot: SceneEngineSnapshot): Promise<void>;
  replaceEffects(snapshot: SceneEngineSnapshot): Promise<void>;
  render(time: number): Promise<void>;
  resize(size: readonly [number, number]): void;
  setGridVisible(visible: boolean): void;
  setTableEditing(editing: boolean): void;
  setSnapshot(snapshot: SceneEngineSnapshot): void;
  setView(view: RenderView): void;
  dispose(): void;
}

export interface EffectEmissionDiagnostic {
  readonly layerId: string;
  readonly effectId: string;
  readonly currentRate: number;
  readonly targetRate: number;
  readonly liveParticles: number;
  readonly capacity: number;
  readonly emissionSequence: number;
  readonly particleLifetime: number;
  readonly liveParticleLifetimes: readonly number[];
  readonly liveParticleRecords: readonly {
    readonly slotIndex: number;
    readonly initializationSeed: number;
    readonly spawnTime: number;
    readonly lifetime: number;
    readonly contextInitializationSeed: number;
    readonly contextPoint: readonly [number, number];
    readonly vanishingPoint: readonly [number, number];
  }[];
  readonly particleContextRecords: readonly {
    readonly slotIndex: number;
    readonly particleInitializationSeed: number;
    readonly initialized: boolean;
    readonly contextInitializationSeed: number;
    readonly contextPoint: readonly [number, number];
    readonly vanishingPoint: readonly [number, number];
  }[];
}

interface AssetDrawEntry {
  readonly id: string;
  readonly drawable: Draw;
  readonly texture: Texture;
  readonly source?: MediaTextureUpload;
}

function disposeAssetEntry(entry: AssetDrawEntry): void {
  entry.drawable.dispose();
  entry.texture.destroy();
  entry.source?.dispose();
}

interface WallGuideEntry {
  readonly drawable: Draw;
  readonly color: readonly number[];
}

interface LightDrawEntry {
  readonly drawable: Draw;
  segmentStorage: StorageBuffer & { destroy(): void };
  segmentCapacity: number;
  segmentCount: number;
}

interface FogDrawEntry {
  readonly layerId: string;
  readonly fog?: Draw;
  readonly clear?: Draw;
  readonly fogGuide?: Draw;
  readonly clearGuide?: Draw;
  readonly wallGuides: readonly WallGuideEntry[];
  readonly handles?: Draw;
  readonly segmentData: Float32Array<ArrayBuffer>;
  readonly lightEffects: readonly LightDrawEntry[];
  readonly lightGuides: readonly Draw[];
  readonly lightTarget: Target;
  readonly radianceCascadeEffects: readonly Effect[];
  readonly radianceResolveEffect?: Effect;
  readonly wallStorage: StorageBuffer & { destroy(): void };
  readonly lightStorage: StorageBuffer & { destroy(): void };
  readonly indirectTarget: Target;
  cullingKey: string;
  lightingKey: string;
  radianceKey: string;
  readonly wallSegmentCount: number;
  readonly geometries: readonly Geometry[];
}

interface EffectDrawEntryBase {
  readonly layerId: string;
  readonly effectId: string;
  readonly definition: EffectRendererDefinition;
  readonly drawable?: Draw;
  readonly guide?: Draw;
  readonly handles?: Draw;
  readonly geometries: readonly Geometry[];
  readonly polygonStorage: StorageBuffer & { destroy(): void };
  readonly emitterMin: readonly [number, number];
  readonly emitterMax: readonly [number, number];
  readonly polygonVertexCount: number;
  readonly geometryKey: string;
}

interface ParticleEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "particle";
  readonly definition: ParticleEffectDefinition;
  readonly contextStorage?: StorageBuffer & { destroy(): void };
  readonly contextInitializer?: Compute;
  readonly contextBytes: number;
  readonly emitter: ParticleEmitter;
  emissionRate: number;
  targetEmissionRate: number;
  particleLifetime: number;
  steadyStatePending: boolean;
}

interface CloudEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "procedural-cloud";
  readonly definition: CloudEffectDefinition;
}

interface AcidPoolEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "procedural-pool";
  readonly definition: AcidPoolEffectDefinition | LavaPoolEffectDefinition | IceFieldEffectDefinition | CreepingVinesEffectDefinition | UnderwaterCausticsEffectDefinition | SpiderWebsEffectDefinition | VortexEffectDefinition;
}

interface BackgroundEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "procedural-background";
  readonly definition: BackgroundEffectDefinition;
}

interface PathEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "procedural-path";
  readonly definition: PathEffectDefinition | ArcLightningEffectDefinition;
  readonly glowDrawable?: Draw;
}

interface PointEffectDrawEntry extends EffectDrawEntryBase {
  readonly family: "procedural-point";
  readonly definition: PortalEffectDefinition;
}

type EffectDrawEntry = ParticleEffectDrawEntry | CloudEffectDrawEntry | AcidPoolEffectDrawEntry | BackgroundEffectDrawEntry | PathEffectDrawEntry | PointEffectDrawEntry;

function isParticleEntry(entry: EffectDrawEntry): entry is ParticleEffectDrawEntry {
  return entry.family === "particle";
}

function isEmitterEntry(entry: EffectDrawEntry): entry is ParticleEffectDrawEntry {
  return entry.family === "particle";
}

function disposeEffectEntry(entry: EffectDrawEntry): void {
  entry.drawable?.dispose();
  entry.guide?.dispose();
  entry.handles?.dispose();
  if (entry.family === "procedural-path") entry.glowDrawable?.dispose();
  if (isParticleEntry(entry)) {
    entry.contextInitializer?.dispose();
    entry.contextStorage?.destroy();
    entry.emitter.dispose();
  }
  entry.geometries.forEach((item) => item.destroy());
  entry.polygonStorage.destroy();
}

function destroyTarget(target: Target): void {
  (target as Target & { destroy?: () => void }).destroy?.();
}

function disposeFogEntry(entry: FogDrawEntry): void {
  entry.fog?.dispose();
  entry.clear?.dispose();
  entry.fogGuide?.dispose();
  entry.clearGuide?.dispose();
  entry.wallGuides.forEach((guide) => guide.drawable.dispose());
  entry.handles?.dispose();
  entry.lightEffects.forEach((light) => {
    light.drawable.dispose();
    light.segmentStorage.destroy();
  });
  entry.lightGuides.forEach((guide) => guide.dispose());
  entry.radianceCascadeEffects.forEach((effect) => effect.dispose());
  entry.radianceResolveEffect?.dispose();
  entry.wallStorage.destroy();
  entry.lightStorage.destroy();
  destroyTarget(entry.lightTarget);
  destroyTarget(entry.indirectTarget);
  entry.geometries.forEach((item) => item.destroy());
}

const EDITOR_RADIANCE_SCALE = 8;
const OUTPUT_RADIANCE_SCALE = 4;
const MAX_RADIANCE_CASCADES = 6;
const WALL_BOUNCE_GAIN = 1.4;
function radianceConfig(size: readonly [number, number], view: RenderView, scale: number) {
  const maxWidth = Math.max(1, Math.ceil(size[0] / scale));
  const maxHeight = Math.max(1, Math.ceil(size[1] / scale));
  const tableAspect = view.display.resolutionPx.width / view.display.resolutionPx.height;
  const field = maxWidth / maxHeight > tableAspect
    ? [Math.max(1, Math.ceil(maxHeight * tableAspect)), maxHeight] as const
    : [maxWidth, Math.max(1, Math.ceil(maxWidth / tableAspect))] as const;
  const cascadeCount = Math.min(MAX_RADIANCE_CASCADES, Math.max(5, Math.ceil(Math.log(1 + 1.5 * Math.hypot(...field)) / Math.log(4))));
  const spacing = 2 ** (cascadeCount - 1);
  const atlas = [Math.ceil(field[0] / spacing) * spacing * 2, Math.ceil(field[1] / spacing) * spacing * 2] as const;
  return { field, atlas, cascadeCount };
}

function radianceLightData(lights: readonly SceneLight[]): Float32Array<ArrayBuffer> {
  return new Float32Array(lights.flatMap((light) => [
    light.position.x,
    light.position.y,
    light.brightLightDistance,
    light.dimLightDistance,
    light.color.r / 255,
    light.color.g / 255,
    light.color.b / 255,
    light.color.a / 255,
  ]));
}

function cullWallSegmentsForLight(segments: Float32Array, light: SceneLight): Float32Array<ArrayBuffer> {
  const radius = Math.max(light.brightLightDistance, light.dimLightDistance);
  if (radius <= 0 || segments.length === 0) return new Float32Array(0);
  const lightX = light.position.x;
  const lightY = light.position.y;
  const radiusSquared = (radius + 0.0001) ** 2;
  const result: number[] = [];
  for (let index = 0; index + 3 < segments.length; index += 4) {
    const ax = segments[index];
    const ay = segments[index + 1];
    const bx = segments[index + 2];
    const by = segments[index + 3];
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    let t = lengthSquared > 0 ? ((lightX - ax) * dx + (lightY - ay) * dy) / lengthSquared : 0;
    t = Math.max(0, Math.min(1, t));
    const nearestX = ax + dx * t - lightX;
    const nearestY = ay + dy * t - lightY;
    if (nearestX * nearestX + nearestY * nearestY <= radiusSquared) {
      result.push(ax, ay, bx, by);
    }
  }
  return new Float32Array(result);
}

function effectEmitterGeometry(sceneEffect: SceneEffect) {
  if (sceneEffect.kind === "portal") {
    const min = [sceneEffect.position.x - sceneEffect.radius, sceneEffect.position.y - sceneEffect.radius] as const;
    const max = [sceneEffect.position.x + sceneEffect.radius, sceneEffect.position.y + sceneEffect.radius] as const;
    const area = Math.PI * sceneEffect.radius * sceneEffect.radius;
    return { min, max, boundsArea: Math.max(0, max[0] - min[0]) * Math.max(0, max[1] - min[1]), polygonArea: area };
  }
  if (sceneEffect.vertices.length === 0) return { min: [0, 0] as const, max: [0, 0] as const, boundsArea: 0, polygonArea: 0 };
  const xs = sceneEffect.vertices.map((vertex) => vertex.x);
  const ys = sceneEffect.vertices.map((vertex) => vertex.y);
  const min = [Math.min(...xs), Math.min(...ys)] as const;
  const max = [Math.max(...xs), Math.max(...ys)] as const;
  const polygonArea = Math.abs(sceneEffect.vertices.reduce((sum, vertex, index) => {
    const next = sceneEffect.vertices[(index + 1) % sceneEffect.vertices.length];
    return sum + vertex.x * next.y - next.x * vertex.y;
  }, 0)) / 2;
  return { min, max, boundsArea: Math.max(0, max[0] - min[0]) * Math.max(0, max[1] - min[1]), polygonArea };
}

function effectDrawGeometryKey(sceneEffect: SceneEffect): string {
  return JSON.stringify(sceneEffect.kind === "portal"
    ? [sceneEffect.kind, sceneEffect.position, sceneEffect.radius, sceneEffect.seed]
    : [sceneEffect.kind, sceneEffect.vertices, sceneEffect.seed]);
}

function effectPoolCapacity(emissionRate: number, maxLifetime: number): number {
  return Math.max(1, Math.min(12_000, Math.ceil(emissionRate * maxLifetime * 1.25)));
}

function visionWallSegmentData(snapshot: SceneEngineSnapshot): Float32Array<ArrayBuffer> {
  const polygons = snapshot.scene.layers.flatMap((layer) =>
    layer.type === "fog" && layer.visible ? layer.obstructionPolygons : []
  );
  return wallSegmentVertices(polygons);
}

function visionMarkerPositions(snapshot: SceneEngineSnapshot): Float32Array<ArrayBuffer> {
  const positions: number[] = [];
  for (const layer of snapshot.scene.layers) {
    if (layer.type !== "markers" || !layer.visible) continue;
    for (const marker of layer.markers) {
      if (!marker.visionEnabled) continue;
      positions.push(marker.position.x, marker.position.y);
    }
  }
  return new Float32Array(positions);
}

function sceneMarkerData(snapshot: SceneEngineSnapshot): Float32Array<ArrayBuffer> {
  const data: number[] = [];
  for (const layer of snapshot.scene.layers) {
    if (layer.type !== "markers" || !layer.visible) continue;
    for (let index = 0; index < layer.markers.length; index += 1) {
      const marker = layer.markers[index];
      const selected = snapshot.selectedMarker?.layerId === layer.id && snapshot.selectedMarker.markerIndex === index;
      data.push(
        marker.position.x,
        marker.position.y,
        selected ? 1 : 0,
        marker.visionEnabled ? 1 : 0,
        marker.color.r / 255,
        marker.color.g / 255,
        marker.color.b / 255,
        1
      );
    }
  }
  return new Float32Array(data);
}

export function createSceneExecutor(
  gpu: Gpu,
  destination: Target,
  plan: RenderPlan,
  shaders: SceneShaders,
  initialView: RenderView,
  initialSnapshot: SceneEngineSnapshot,
  initialUploads: readonly MediaTextureUpload[] = initialSnapshot.scene.assets.map(() => createFallbackImageUpload())
): SceneExecutor {
  const size = destination.size;
  const sceneA = target(gpu, { size, format: "rgba16float", msaa: 4, label: "scene-a" });
  const sceneB = target(gpu, { size, format: "rgba16float", msaa: 4, label: "scene-b" });
  const fogMaskTarget = target(gpu, { size, format: "rgba8unorm", msaa: 4, label: "fog-mask" });
  const featheredFogTarget = target(gpu, { size, format: "rgba8unorm", label: "feathered-fog-mask" });
  const compositeTarget = target(gpu, { size, format: "rgba16float", msaa: 4, label: "editor-composite" });
  const visionMaskTarget = target(gpu, { size, format: "rgba8unorm", label: "vision-mask" });
  const radianceScale = plan.showEditorGrid ? EDITOR_RADIANCE_SCALE : OUTPUT_RADIANCE_SCALE;
  let radiance = radianceConfig(size, initialView, radianceScale);
  const radianceCascades = [
    target(gpu, { size: radiance.atlas, format: "rgba16float", label: "radiance-cascade-a" }),
    target(gpu, { size: radiance.atlas, format: "rgba16float", label: "radiance-cascade-b" }),
  ] as const;
  const emptyIndirectLightTarget = target(gpu, {
    size: radiance.field,
    colors: [{ format: "rgba16float" }, { format: "rgba16float" }],
    label: "indirect-light",
  });
  const linearSampler = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
  const nearestSampler = sampler(gpu, { minFilter: "nearest", magFilter: "nearest" });
  const imageSampler = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
  let gridVisible = plan.showGrid;
  let tableEditing = false;
  let view = initialView;
  let snapshot = initialSnapshot;
  let renderSize = { width: size[0], height: size[1] };
  let projection = compileProjection(view, renderSize);
  let perspective = compileEffectPerspective(view.table, view.display);
  const spatialParams = () => projectionUniforms(projection);
  const effectSpatialParams = () => ({
    ...spatialParams(),
    perspective_center: perspective.centerGrid,
  });
  const spatialParamsWithCssScale = () => ({
    ...spatialParams(),
    target_pixels_per_css_pixel: projection.targetPixelsPerCssPixel,
  });
  const radianceSpatialParams = () => projectionUniforms(compileProjection(
    { kind: "output", table: view.table, display: view.display },
    { width: radiance.field[0], height: radiance.field[1] }
  ));
  const assetParams = (asset: SceneEngineSnapshot["scene"]["assets"][number]) => ({
    ...spatialParams(),
    time: 0,
    asset_origin: [asset.transform.x, asset.transform.y],
    asset_size: [asset.transform.width, asset.transform.height],
    asset_rotation: (asset.transform.rotation * Math.PI) / 180,
  });
  const selectionParams = () => {
    const asset = snapshot.scene.assets.find((candidate) => candidate.id === snapshot.selectedAssetId);
    const transform = asset?.transform ?? { x: 0, y: 0, width: 0, height: 0, rotation: 0 };
    const layerVisible = asset
      ? snapshot.scene.layers.find((layer) => layer.id === asset.layerId)?.visible ?? false
      : false;
    return {
      asset_origin: [transform.x, transform.y],
      asset_size: [transform.width, transform.height],
      asset_rotation: (transform.rotation * Math.PI) / 180,
      selected: asset && plan.showEditorGrid && asset.visible && layerVisible ? 1 : 0,
      table_editing: tableEditing && plan.showEditorGrid ? 1 : 0,
      interaction_point: [snapshot.fogCursorPoint?.x ?? snapshot.effectCursorPoint?.x ?? 0, snapshot.fogCursorPoint?.y ?? snapshot.effectCursorPoint?.y ?? 0],
      snap_point: [snapshot.gridSnapPoint?.x ?? 0, snapshot.gridSnapPoint?.y ?? 0],
      interaction_active: (snapshot.fogCursorPoint || snapshot.effectCursorPoint) && plan.showEditorGrid ? 1 : 0,
      interaction_clear: snapshot.fogCursorCollection === "clear" ? 1 : 0,
      interaction_wall: snapshot.fogCursorCollection === "wall" ? 1 : 0,
      interaction_effect: snapshot.effectCursorPoint && !snapshot.fogCursorPoint ? 1 : 0,
      snap_active: snapshot.gridSnapPoint && plan.showEditorGrid ? 1 : 0,
    };
  };
  const particleEffectParams = (
    sceneEffect: ParticleSceneEffect,
    time: number,
    emitterMin: readonly [number, number] = [0, 0],
    emitterMax: readonly [number, number] = [0, 0],
    polygonVertexCount = sceneEffect.vertices.length,
  ) => {
    const definition = effectRendererDefinition(sceneEffect);
    if (definition.family !== "particle") throw new Error(`Effect '${sceneEffect.kind}' is not a particle effect`);
    return {
      ...effectSpatialParams(),
      time,
      seed: sceneEffect.seed,
      color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
      opacity: sceneEffect.opacity,
      ...definition.liveUniforms(sceneEffect),
      emitter_min: emitterMin,
      emitter_max: emitterMax,
      polygon_vertex_count: polygonVertexCount,
    };
  };
  const cloudEffectParams = (
    sceneEffect: CloudSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    coverage: sceneEffect.coverage,
    cloud_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const acidPoolEffectParams = (
    sceneEffect: AcidPoolSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    bubbles: sceneEffect.bubbles,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const lavaPoolEffectParams = (
    sceneEffect: LavaPoolSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    crust: sceneEffect.crust,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    min_temperature: sceneEffect.minTemperature,
    max_temperature: sceneEffect.maxTemperature,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const iceFieldEffectParams = (
    sceneEffect: IceFieldSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    frost: sceneEffect.frost,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const creepingVinesEffectParams = (
    sceneEffect: CreepingVinesSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    growth: sceneEffect.growth,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const underwaterCausticsEffectParams = (
    sceneEffect: UnderwaterCausticsSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    intensity: sceneEffect.intensity,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const openPathLength = (vertices: readonly { readonly x: number; readonly y: number }[]) =>
    vertices.slice(1).reduce((total, point, index) => {
      const previous = vertices[index]!;
      return total + Math.hypot(point.x - previous.x, point.y - previous.y);
    }, 0);
  const arcLightningEffectParams = (
    sceneEffect: ArcLightningSceneEffect,
    time: number,
    transition: number,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    width: sceneEffect.width,
    intensity: sceneEffect.intensity,
    path_length: openPathLength(sceneEffect.vertices),
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
  });
  const spiderWebsEffectParams = (
    sceneEffect: SpiderWebsSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    coverage: sceneEffect.coverage,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const backgroundEffectParams = (
    sceneEffect: HeatShimmerSceneEffect | RgbShiftSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    intensity: sceneEffect.intensity,
    pool_scale: sceneEffect.scale,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const proceduralPoolEffectParams = (
    sceneEffect: AcidPoolSceneEffect | LavaPoolSceneEffect | IceFieldSceneEffect | CreepingVinesSceneEffect | UnderwaterCausticsSceneEffect | SpiderWebsSceneEffect | VortexSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => sceneEffect.kind === "acid-pool"
    ? acidPoolEffectParams(sceneEffect, time, transition, polygonVertexCount)
    : sceneEffect.kind === "lava-pool"
      ? lavaPoolEffectParams(sceneEffect, time, transition, polygonVertexCount)
      : sceneEffect.kind === "ice-field"
        ? iceFieldEffectParams(sceneEffect, time, transition, polygonVertexCount)
        : sceneEffect.kind === "creeping-vines"
          ? creepingVinesEffectParams(sceneEffect, time, transition, polygonVertexCount)
          : sceneEffect.kind === "underwater-caustics"
            ? underwaterCausticsEffectParams(sceneEffect, time, transition, polygonVertexCount)
            : sceneEffect.kind === "spider-webs"
              ? spiderWebsEffectParams(sceneEffect, time, transition, polygonVertexCount)
              : vortexEffectParams(sceneEffect, time, transition, polygonVertexCount);
  const vortexEffectParams = (
    sceneEffect: VortexSceneEffect,
    time: number,
    transition: number,
    polygonVertexCount = sceneEffect.vertices.length,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    swirl: sceneEffect.swirl,
    eye_size: sceneEffect.eyeSize,
    direction: sceneEffect.clockwise ? 1.0 : -1.0,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
    polygon_vertex_count: polygonVertexCount,
  });
  const portalEffectParams = (
    sceneEffect: PortalSceneEffect,
    time: number,
    transition: number,
  ) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    center: [sceneEffect.position.x, sceneEffect.position.y],
    radius: sceneEffect.radius,
    swirl: sceneEffect.swirl,
    rim: sceneEffect.rim,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
  });
  const wallOfFireParams = (sceneEffect: WallOfFireSceneEffect, time: number, transition: number) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    width: sceneEffect.width,
    intensity: sceneEffect.intensity,
    speed: sceneEffect.speed,
    turbulence: sceneEffect.turbulence,
    transition,
  });
  const wallOfFireGlowParams = (sceneEffect: WallOfFireSceneEffect, time: number, transition: number) => ({
    ...effectSpatialParams(),
    time,
    seed: sceneEffect.seed,
    color: [sceneEffect.color.r / 255, sceneEffect.color.g / 255, sceneEffect.color.b / 255],
    opacity: sceneEffect.opacity,
    width: sceneEffect.width,
    intensity: sceneEffect.intensity,
    speed: sceneEffect.speed,
    transition,
  });
  const signature = (output: Target): TargetSignature => ({
    colors: output.colors.map((color) => color.format),
    depth: output.depth?.format,
    sampleCount: output.sampleCount,
  });
  const compileEffectEntry = (entry: EffectDrawEntry) => {
    return entry.family === "procedural-path"
      ? [
          ...(entry.glowDrawable ? [entry.glowDrawable.compile(signature(sceneA))] : []),
          ...(entry.drawable ? [entry.drawable.compile(signature(sceneA))] : []),
        ]
      : entry.drawable ? [entry.drawable.compile(signature(sceneA))] : [];
  };

  const createAssetEntries = (
    sourceSnapshot: SceneEngineSnapshot,
    uploads: readonly MediaTextureUpload[]
  ): AssetDrawEntry[] => {
    const entries: AssetDrawEntry[] = [];
    try {
      sourceSnapshot.scene.assets.forEach((asset, index) => {
        const upload = uploads[index] ?? createFallbackImageUpload();
        const texture = gpu.device.createTexture({
          kind: "2d",
          size: [upload.width, upload.height],
          format: "rgba8unorm-srgb",
          usage: ["copy_dst", "texture_binding", "render_attachment"],
          label: `scene-media:${asset.id}`,
        });
        try {
          upload.upload(gpu, texture);
          const dynamic = typeof upload.update === "function";
          if (!dynamic) upload.dispose();
          entries.push({
            id: asset.id,
            texture,
            ...(dynamic ? { source: upload } : {}),
            drawable: draw(gpu, {
              shader: shaders.assets,
              vertices: 6,
              blend: "premultiplied",
              label: `asset:${asset.id}`,
              set: { map_texture: texture, texture_sampler: imageSampler, params: assetParams(asset) },
            }),
          });
        } catch (error) {
          texture.destroy();
          upload.dispose();
          throw error;
        }
      });
      return entries;
    } catch (error) {
      entries.forEach(disposeAssetEntry);
      throw error;
    }
  };

  const createFogEntries = (sourceSnapshot: SceneEngineSnapshot): FogDrawEntry[] =>
    sourceSnapshot.scene.layers.flatMap((layer) => {
      if (layer.type !== "fog") return [];
      const makeDraw = (polygons: typeof layer.fogPolygons, value: number, label: string) => {
        const mesh = tessellateFogPolygons(polygons);
        if (!mesh) return undefined;
        const meshGeometry = geometry(gpu, {
          buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: mesh.vertices }],
          indices: mesh.indices,
          topology: "triangle-list",
          label,
        });
        return {
          geometry: meshGeometry,
          drawable: draw(gpu, {
            shader: shaders.fogMask,
            geometry: meshGeometry,
            label,
            set: { params: { ...spatialParams(), fog_value: value } },
          }),
        };
      };
      const fog = makeDraw(layer.fogPolygons, 1, `fog-fill:${layer.id}`);
      const clear = makeDraw(layer.fogClearPolygons, 0, `fog-clear:${layer.id}`);
      const makeGuide = (polygons: typeof layer.fogPolygons, color: readonly number[], label: string) => {
        const vertices = outlineFogPolygons(polygons);
        if (!vertices) return undefined;
        const guideGeometry = geometry(gpu, {
          buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: vertices }],
          topology: "line-list",
          label,
        });
        return {
          geometry: guideGeometry,
          drawable: draw(gpu, {
            shader: shaders.fogGuide,
            geometry: guideGeometry,
            blend: "premultiplied",
            label,
            set: { params: { ...spatialParams(), color } },
          }),
        };
      };
      const fogGuide = makeGuide(layer.fogPolygons, [0.82, 0.2, 0.95, 0.9], `fog-guide:${layer.id}`);
      const clearGuide = makeGuide(layer.fogClearPolygons, [0.12, 0.68, 1, 0.9], `fog-clear-guide:${layer.id}`);
      const wallGuideEntries = (["wall", "window", "closed-opening", "open-opening"] as const).flatMap((group) => {
        const polygons = layer.obstructionPolygons.filter((polygon) =>
          obstructionGuideGroup(polygon.kind ?? "wall", polygon.open === true) === group
        );
        const wallVertices = outlineWallPolygons(polygons);
        if (!wallVertices) return [];
        const wallGuideGeometry = geometry(gpu, {
          buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: wallVertices }],
          topology: "line-list",
          label: `wall-guide:${layer.id}:${group}`,
        });
        const color = [...obstructionGuideColor(group)];
        return [{
          geometry: wallGuideGeometry,
          color,
          drawable: draw(gpu, {
            shader: shaders.fogGuide,
            geometry: wallGuideGeometry,
            blend: "premultiplied",
            label: `wall-guide:${layer.id}:${group}`,
            set: { params: { ...spatialParams(), color } },
          }),
        }];
      });
      const wallGuides = wallGuideEntries.map((entry) => ({ drawable: entry.drawable, color: entry.color }));
      const wallGuideGeometries = wallGuideEntries.map((entry) => entry.geometry);
      const selection = sourceSnapshot.selectedFogPolygon?.layerId === layer.id
        ? sourceSnapshot.selectedFogPolygon
        : undefined;
      const selectedPolygon = selection
        ? (selection.collection === "fog" ? layer.fogPolygons : selection.collection === "clear" ? layer.fogClearPolygons : layer.obstructionPolygons)[selection.polygonIndex]
        : undefined;
      const handleGeometry = selectedPolygon ? geometry(gpu, {
        buffers: [{
          attributes: {
            point_grid: { format: "float32x2", location: 0, offset: 0 },
            corner: { format: "float32x2", location: 1, offset: 8 },
          },
          stride: 16,
          data: fogHandleVertices(selectedPolygon),
        }],
        topology: "triangle-list",
        label: `fog-handles:${layer.id}`,
      }) : undefined;
      const handles = handleGeometry ? draw(gpu, {
        shader: shaders.fogHandle,
        geometry: handleGeometry,
        label: `fog-handles:${layer.id}`,
        set: { params: { ...spatialParamsWithCssScale(), color: selection?.collection === "fog" ? [0.82, 0.2, 0.95, 1] : selection?.collection === "clear" ? [0.12, 0.68, 1, 1] : [1.0, 0.58, 0.12, 1] } },
      }) : undefined;
      const segmentData = wallSegmentVertices(layer.obstructionPolygons);
      const wallStorage = storage(gpu, Math.max(16, segmentData.byteLength)) as StorageBuffer & { destroy(): void };
      if (segmentData.byteLength > 0) wallStorage.write(segmentData);
      const lightData = radianceLightData(layer.lightSources);
      const lightStorage = storage(gpu, Math.max(32, lightData.byteLength)) as StorageBuffer & { destroy(): void };
      if (lightData.byteLength > 0) lightStorage.write(lightData);
      const indirectTarget = target(gpu, {
        size: radiance.field,
        colors: [{ format: "rgba16float" }, { format: "rgba16float" }],
        label: `indirect-light:${layer.id}`,
      });
      const layerLightTarget = target(gpu, {
        size: [renderSize.width, renderSize.height],
        format: "rgba16float",
        label: `light-accumulation:${layer.id}`,
      });
      const lightEffects = layer.lightSources.map((light, index) => {
        const culledSegments = cullWallSegmentsForLight(segmentData, light);
        const lightSegmentStorage = storage(gpu, Math.max(16, culledSegments.byteLength)) as StorageBuffer & { destroy(): void };
        if (culledSegments.byteLength > 0) lightSegmentStorage.write(culledSegments);
        return {
          drawable: draw(gpu, {
            shader: shaders.lightAccumulation,
            vertices: 6,
            label: `light:${layer.id}:${index}`,
            blend: "additive",
            set: {
              segments: lightSegmentStorage,
              params: {
                ...spatialParamsWithCssScale(),
                light_position: [light.position.x, light.position.y],
                bright_distance: light.brightLightDistance,
                dim_distance: light.dimLightDistance,
                segment_count: culledSegments.length / 4,
                shadow_sample_count: plan.showEditorGrid ? 2 : 4,
                color: [light.color.r / 255, light.color.g / 255, light.color.b / 255, 1],
                energy: light.color.a / 255,
              },
            },
          }),
          segmentStorage: lightSegmentStorage,
          segmentCapacity: Math.max(16, culledSegments.byteLength),
          segmentCount: culledSegments.length / 4,
        };
      });
      const lightGuides = layer.lightSources.map((light, index) => draw(gpu, {
        shader: shaders.lightGuide,
        vertices: 6,
        label: `light-guide:${layer.id}:${index}`,
        blend: "premultiplied",
        set: { params: {
          ...spatialParamsWithCssScale(),
          position: [light.position.x, light.position.y],
          bright_distance: light.brightLightDistance,
          dim_distance: light.dimLightDistance,
          color: [light.color.r / 255, light.color.g / 255, light.color.b / 255, 1],
          energy: light.color.a / 255,
          selected: sourceSnapshot.selectedLight?.layerId === layer.id && sourceSnapshot.selectedLight.lightIndex === index ? 1 : 0,
        } },
      }));
      const radianceCascadeEffects = layer.lightSources.length > 0
        ? Array.from({ length: MAX_RADIANCE_CASCADES }, (_, cascade) => effect(gpu, shaders.radianceCascade, {
            label: `radiance-cascade:${layer.id}:${cascade}`,
            set: {
              params: {
                state: [cascade, cascade < radiance.cascadeCount - 1 ? 1 : 0, 0, 0],
                field_size: radiance.field,
                target_to_grid_offset: radianceSpatialParams().target_to_grid_offset,
                pixels_per_grid: radianceSpatialParams().pixels_per_grid,
                segment_count: segmentData.length / 4,
                light_count: layer.lightSources.length,
                bounce_gain: WALL_BOUNCE_GAIN,
              },
              upper_tex: radianceCascades[1],
              segments: wallStorage,
              lights: lightStorage,
            },
          }))
        : [];
      const radianceResolveEffect = layer.lightSources.length > 0
        ? effect(gpu, shaders.radianceResolve, {
            label: `radiance-resolve:${layer.id}`,
            blend: "additive",
            set: {
              cascade_tex: radianceCascades[0],
              segments: wallStorage,
              lights: lightStorage,
              params: {
                field_size: radiance.field,
                target_to_grid_offset: radianceSpatialParams().target_to_grid_offset,
                pixels_per_grid: radianceSpatialParams().pixels_per_grid,
                segment_count: segmentData.length / 4,
                light_count: layer.lightSources.length,
              },
            },
          })
        : undefined;
      return [{
        layerId: layer.id,
        fog: fog?.drawable,
        clear: clear?.drawable,
        fogGuide: fogGuide?.drawable,
        clearGuide: clearGuide?.drawable,
        wallGuides,
        handles,
        segmentData,
        lightEffects,
        lightGuides,
        lightTarget: layerLightTarget,
        radianceCascadeEffects,
        radianceResolveEffect,
        wallStorage,
        lightStorage,
        indirectTarget,
        cullingKey: "",
        lightingKey: "",
        radianceKey: "",
        wallSegmentCount: segmentData.length / 4,
        geometries: [fog?.geometry, clear?.geometry, fogGuide?.geometry, clearGuide?.geometry, ...wallGuideGeometries, handleGeometry].filter((item): item is Geometry => item !== undefined),
      }];
    });

  const createEffectEntry = (layerId: string, sceneEffect: SceneEffect, steadyState = false): EffectDrawEntry | undefined => {
    const definition = effectRendererDefinition(sceneEffect);
    const emitterGeometry = effectEmitterGeometry(sceneEffect);
    const polygonData = new Float32Array(sceneEffect.kind === "portal" ? [] : sceneEffect.vertices.flatMap((vertex) => [vertex.x, vertex.y]));
    const polygonStorage = storage(gpu, Math.max(8, polygonData.byteLength)) as StorageBuffer & { destroy(): void };
    if (polygonData.byteLength > 0) polygonStorage.write(polygonData);
    const guideVertices = plan.showEditorGrid
      ? sceneEffect.kind === "portal" ? outlineCircle(sceneEffect.position, sceneEffect.radius)
        : definition.family === "procedural-path" ? outlineOpenPath(sceneEffect.vertices) : outlinePolygon(sceneEffect.vertices)
      : null;
    const guideGeometry = guideVertices ? geometry(gpu, {
      buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: guideVertices }],
      topology: "line-list",
      label: `${sceneEffect.kind}-guide:${sceneEffect.id}`,
    }) : undefined;
    const handleVertices = plan.showEditorGrid
      ? sceneEffect.kind === "portal"
        ? polygonHandleVertices([{ x: sceneEffect.position.x + sceneEffect.radius, y: sceneEffect.position.y }])
        : sceneEffect.vertices.length > 0 ? polygonHandleVertices(sceneEffect.vertices) : null
      : null;
    const handleGeometry = handleVertices ? geometry(gpu, {
      buffers: [{
        attributes: {
          point_grid: { format: "float32x2", location: 0, offset: 0 },
          corner: { format: "float32x2", location: 1, offset: 8 },
        },
        stride: 16,
        data: handleVertices,
      }],
      topology: "triangle-list",
      label: `${sceneEffect.kind}-handles:${sceneEffect.id}`,
    }) : undefined;
    const common = {
      layerId,
      effectId: sceneEffect.id,
      definition,
      geometries: [guideGeometry, handleGeometry].filter((item): item is Geometry => item !== undefined),
      polygonStorage,
      emitterMin: emitterGeometry.min,
      emitterMax: emitterGeometry.max,
      polygonVertexCount: sceneEffect.kind === "portal" ? 0 : sceneEffect.vertices.length,
      geometryKey: effectDrawGeometryKey(sceneEffect),
      guide: guideGeometry ? draw(gpu, {
        shader: shaders.fogGuide,
        geometry: guideGeometry,
        blend: "premultiplied" as const,
        label: `${sceneEffect.kind}-guide:${sceneEffect.id}`,
        set: { params: { ...spatialParams(), color: definition.guideColor } },
      }) : undefined,
      handles: handleGeometry ? draw(gpu, {
        shader: shaders.fogHandle,
        geometry: handleGeometry,
        blend: "premultiplied" as const,
        label: `${sceneEffect.kind}-handles:${sceneEffect.id}`,
        set: { params: { ...spatialParamsWithCssScale(), color: definition.handleColor } },
      }) : undefined,
    };
    if (definition.family === "procedural-point") {
      if (sceneEffect.kind !== "portal") throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
      const extent = 1.15;
      const corners = new Float32Array([
        -extent, -extent, extent, -extent, -extent, extent,
        -extent, extent, extent, -extent, extent, extent,
      ]);
      const pointGeometry = geometry(gpu, {
        buffers: [{ attributes: { local: { format: "float32x2", location: 0 } }, data: corners }],
        topology: "triangle-list",
        label: `portal:${sceneEffect.id}`,
      });
      return {
        ...common,
        family: "procedural-point",
        definition,
        geometries: [...common.geometries, pointGeometry],
        drawable: draw(gpu, {
          shader: definition.shader(shaders),
          geometry: pointGeometry,
          blend: definition.blend,
          label: `portal:${sceneEffect.id}`,
          set: { params: portalEffectParams(sceneEffect, 0, 1) },
        }),
      };
    }
    if (definition.family === "procedural-path") {
      if (sceneEffect.kind !== "wall-of-fire" && sceneEffect.kind !== "arc-lightning") throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
      const isArcLightning = sceneEffect.kind === "arc-lightning";
      const pathMesh = buildOpenPathMesh(sceneEffect.vertices, isArcLightning ? { capApexAtEndpoint: false, capDepth: 0.35 } : {});
      const glowPathMesh = sceneEffect.kind === "wall-of-fire"
        ? buildOpenPathMesh(sceneEffect.vertices, { capApexAtEndpoint: false, capDepth: 0.5 })
        : null;
      const label = `${sceneEffect.kind}:${sceneEffect.id}`;
      const bodyGeometry = pathMesh ? geometry(gpu, {
        buffers: [{
          attributes: {
            center_grid: { format: "float32x2", location: 0, offset: 0 },
            extrusion: { format: "float32x2", location: 1, offset: 8 },
            path_distance: { format: "float32", location: 2, offset: 16 },
            lateral: { format: "float32", location: 3, offset: 20 },
            path_offset: { format: "float32", location: 4, offset: 24 },
          },
          stride: 28,
          data: pathMesh.vertices,
        }],
        indices: pathMesh.indices,
        topology: "triangle-list",
        label,
      }) : undefined;
      const glowGeometry = glowPathMesh ? geometry(gpu, {
        buffers: [{
          attributes: {
            center_grid: { format: "float32x2", location: 0, offset: 0 },
            extrusion: { format: "float32x2", location: 1, offset: 8 },
            path_distance: { format: "float32", location: 2, offset: 16 },
            lateral: { format: "float32", location: 3, offset: 20 },
            path_offset: { format: "float32", location: 4, offset: 24 },
          },
          stride: 28,
          data: glowPathMesh.vertices,
        }],
        indices: glowPathMesh.indices,
        topology: "triangle-list",
        label: `${label}-glow`,
      }) : undefined;
      const bodyParams = isArcLightning
        ? arcLightningEffectParams(sceneEffect, 0, 1)
        : wallOfFireParams(sceneEffect, 0, 1);
      return {
        ...common,
        family: "procedural-path",
        definition,
        geometries: [...common.geometries, ...(bodyGeometry ? [bodyGeometry] : []), ...(glowGeometry ? [glowGeometry] : [])],
        drawable: bodyGeometry ? draw(gpu, {
          shader: definition.shader(shaders),
          geometry: bodyGeometry,
          blend: definition.blend,
          label,
          set: { params: bodyParams },
        }) : undefined,
        glowDrawable: glowGeometry && definition.kind === "wall-of-fire" ? draw(gpu, {
          shader: definition.glowShader(shaders),
          geometry: glowGeometry,
          blend: "additive",
          label: `${label}-glow`,
          set: { params: wallOfFireGlowParams(sceneEffect as WallOfFireSceneEffect, 0, 1) },
        }) : undefined,
      };
    }
    if (definition.family === "procedural-cloud") {
      if (sceneEffect.kind !== "cloud") throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
      const mesh = tessellatePolygon(sceneEffect.vertices);
      const cloudGeometry = mesh ? geometry(gpu, {
        buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: mesh.vertices }],
        indices: mesh.indices,
        topology: "triangle-list",
        label: `cloud:${sceneEffect.id}`,
      }) : undefined;
      return {
        ...common,
        family: "procedural-cloud",
        definition,
        geometries: [...common.geometries, ...(cloudGeometry ? [cloudGeometry] : [])],
        drawable: cloudGeometry ? draw(gpu, {
          shader: definition.shader(shaders),
          geometry: cloudGeometry,
          blend: definition.blend,
          label: `cloud:${sceneEffect.id}`,
          set: {
            polygon_vertices: polygonStorage,
            params: cloudEffectParams(sceneEffect, 0, 1, sceneEffect.vertices.length),
          },
        }) : undefined,
      };
    }
    if (definition.family === "procedural-background") {
      if (sceneEffect.kind !== "heat-shimmer" && sceneEffect.kind !== "rgb-shift") throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
      const mesh = tessellatePolygon(sceneEffect.vertices);
      const label = `${sceneEffect.kind}:${sceneEffect.id}`;
      const backgroundGeometry = mesh ? geometry(gpu, {
        buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: mesh.vertices }],
        indices: mesh.indices,
        topology: "triangle-list",
        label,
      }) : undefined;
      return {
        ...common,
        family: "procedural-background",
        definition,
        geometries: [...common.geometries, ...(backgroundGeometry ? [backgroundGeometry] : [])],
        drawable: backgroundGeometry ? draw(gpu, {
          shader: definition.shader(shaders),
          geometry: backgroundGeometry,
          blend: definition.blend,
          label,
          set: {
            scene: sceneA,
            texture_sampler: linearSampler,
            polygon_vertices: polygonStorage,
            params: backgroundEffectParams(sceneEffect, 0, 1, sceneEffect.vertices.length),
          },
        }) : undefined,
      };
    }
    if (definition.family === "procedural-pool") {
      if (sceneEffect.kind !== "acid-pool" && sceneEffect.kind !== "lava-pool" && sceneEffect.kind !== "ice-field" && sceneEffect.kind !== "creeping-vines" && sceneEffect.kind !== "underwater-caustics" && sceneEffect.kind !== "spider-webs" && sceneEffect.kind !== "vortex") throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
      const mesh = tessellatePolygon(sceneEffect.vertices);
      const label = `${sceneEffect.kind}:${sceneEffect.id}`;
      const poolGeometry = mesh ? geometry(gpu, {
        buffers: [{ attributes: { point_grid: { format: "float32x2", location: 0 } }, data: mesh.vertices }],
        indices: mesh.indices,
        topology: "triangle-list",
        label,
      }) : undefined;
      const params = proceduralPoolEffectParams(sceneEffect, 0, 1, sceneEffect.vertices.length);
      return {
        ...common,
        family: "procedural-pool",
        definition,
        geometries: [...common.geometries, ...(poolGeometry ? [poolGeometry] : [])],
        drawable: poolGeometry ? draw(gpu, {
          shader: definition.shader(shaders),
          geometry: poolGeometry,
          blend: definition.blend,
          label,
          set: {
            polygon_vertices: polygonStorage,
            params,
          },
        }) : undefined,
      };
    }
    if (!isParticleEffect(sceneEffect)) throw new Error(`Effect '${sceneEffect.kind}' does not match its renderer definition`);
    const maximumDensity = definition.maxDensity;
    const densityScale = plan.particleDensityScale;
    const density = Math.min(Math.max(sceneEffect.density, 0), maximumDensity) * densityScale;
    const capacityDensity = maximumDensity * densityScale;
    const visibleFraction = emitterGeometry.boundsArea > 0 ? emitterGeometry.polygonArea / emitterGeometry.boundsArea : 0;
    const emissionRate = visibleFraction > 0 ? density * emitterGeometry.polygonArea / visibleFraction : 0;
    const capacityEmissionRate = visibleFraction > 0 ? capacityDensity * emitterGeometry.polygonArea / visibleFraction : 0;
    const maxParticleLifetime = definition.maxParticleLifetime;
    const particleLifetime = definition.particleLifetime(sceneEffect.speed);
    const emitter = createParticleEmitter(gpu, {
      seed: sceneEffect.seed,
      capacity: effectPoolCapacity(capacityEmissionRate, maxParticleLifetime),
      maxLifetime: maxParticleLifetime,
      initialParticleLifetime: particleLifetime,
      rateRampSeconds: 0.24,
      label: `${sceneEffect.kind}-emitter:${sceneEffect.id}`,
    }, shaders.particleEmitter);
    const contextBytes = definition.context?.bytesPerParticle ?? 0;
    const contextStorage = definition.context
      ? storage(gpu, emitter.capacity * contextBytes) as StorageBuffer & { destroy(): void }
      : undefined;
    contextStorage?.write(new Uint8Array(emitter.capacity * contextBytes));
    const contextInitializer = contextStorage && definition.context ? compute(gpu, definition.context.shader(shaders), {
      label: `${sceneEffect.kind}-context:${sceneEffect.id}`,
      set: { particles: emitter.particleStorage, contexts: contextStorage },
    }) : undefined;
    if (capacityEmissionRate <= 0 && !guideGeometry && !handleGeometry) {
      polygonStorage.destroy();
      contextStorage?.destroy();
      emitter.dispose();
      return undefined;
    }
    return {
      ...common,
      family: "particle",
      definition,
      contextStorage,
      contextInitializer,
      contextBytes,
      emitter,
      emissionRate,
      targetEmissionRate: 0,
      particleLifetime,
      steadyStatePending: steadyState,
      drawable: capacityEmissionRate > 0 ? draw(gpu, {
        shader: definition.shader(shaders),
        vertices: 6,
        instances: emitter.capacity,
        blend: definition.blend,
        label: `${sceneEffect.kind}:${sceneEffect.id}`,
        set: {
          polygon_vertices: polygonStorage,
          particles: emitter.particleStorage,
          ...(contextStorage ? { contexts: contextStorage } : {}),
          params: particleEffectParams(sceneEffect, 0, emitterGeometry.min, emitterGeometry.max, sceneEffect.vertices.length),
        },
      }) : undefined,
    };
  };

  let assetEntries = createAssetEntries(initialSnapshot, initialUploads);
  let fogEntries = createFogEntries(initialSnapshot);
  let effectsSceneId = initialSnapshot.scene.id;
  let effectTransitions = createInitialEffectTransitions(initialSnapshot.scene);
  let effectEntries = effectTransitions.entries.flatMap((entry) => {
    if (entry.progress <= 0 && entry.target <= 0) return [];
    const effectEntry = createEffectEntry(entry.layerId, entry.effect, true);
    return effectEntry ? [effectEntry] : [];
  });
  let lastTransitionTime: number | undefined;
  const environmentParams = () => {
    const environment = snapshot.scene.environment;
    return {
      grid_color: environment.grid.color
        ? [environment.grid.color.r / 255, environment.grid.color.g / 255, environment.grid.color.b / 255, 1]
        : [1, 1, 1, 1],
      grid_opacity: environment.grid.opacity,
      grid_auto: environment.grid.color ? 0 : 1,
      ambient_color: [environment.ambient.color.r / 255, environment.ambient.color.g / 255, environment.ambient.color.b / 255, 1],
      ambient_intensity: environment.ambient.intensity,
    };
  };
  const createVisionWallStorage = (sourceSnapshot: SceneEngineSnapshot) => {
    const segmentData = visionWallSegmentData(sourceSnapshot);
    const buffer = storage(gpu, Math.max(16, segmentData.byteLength)) as StorageBuffer & { destroy(): void };
    if (segmentData.byteLength > 0) buffer.write(segmentData);
    return { buffer, segmentCount: segmentData.length / 4 };
  };
  let visionWalls = createVisionWallStorage(initialSnapshot);
  let exploredTexture = gpu.device.createTexture({
    kind: "2d",
    size: [1, 1],
    format: "rgba8unorm",
    usage: ["copy_dst", "texture_binding"],
    label: "explored-mask",
  });
  let exploredSource: ExploredMask | null | undefined = null;
  const uploadExploredMask = (mask: ExploredMask | undefined) => {
    if (mask === exploredSource) return;
    exploredSource = mask;
    const width = mask?.columns ?? 1;
    const height = mask?.rows ?? 1;
    const data = new Uint8Array(width * height * 4);
    if (mask) {
      for (let index = 0; index < mask.cells.length; index += 1) {
        const value = mask.cells[index];
        const offset = index * 4;
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    } else {
      data[3] = 255;
    }
    const nextTexture = gpu.device.createTexture({
      kind: "2d",
      size: [width, height],
      format: "rgba8unorm",
      usage: ["copy_dst", "texture_binding"],
      label: "explored-mask",
    });
    gpu.gpu.queue.writeTexture(
      { texture: nextTexture.gpu },
      data,
      { bytesPerRow: width * 4, rowsPerImage: height },
      [width, height, 1]
    );
    const previousTexture = exploredTexture;
    exploredTexture = nextTexture;
    previousTexture.destroy();
  };
  const initialVisionMarkers = visionMarkerPositions(initialSnapshot);
  let visionMarkersStorage = storage(gpu, Math.max(16, initialVisionMarkers.byteLength)) as StorageBuffer & { destroy(): void };
  let visionMarkersCapacity = Math.max(16, initialVisionMarkers.byteLength);
  if (initialVisionMarkers.byteLength > 0) visionMarkersStorage.write(initialVisionMarkers);
  let visionMarkerCount = initialVisionMarkers.length / 2;
  let visionMarkersKey = Array.from(initialVisionMarkers).join(",");
  const visionMaskParams = (livePlay: LivePlayState, sampleCount: number) => ({
    ...spatialParams(),
    vision_radius: livePlay.visionRadius,
    marker_count: visionMarkerCount,
    segment_count: visionWalls.segmentCount,
    sample_count: sampleCount,
  });
  const visionMask = draw(gpu, {
    shader: shaders.visionMask,
    vertices: 6,
    label: "vision-mask",
    set: {
      segments: visionWalls.buffer,
      markers: visionMarkersStorage,
      params: visionMaskParams(initialSnapshot.scene.livePlay, 1),
    },
  });
  const syncVisionMarkers = (sourceSnapshot: SceneEngineSnapshot) => {
    const data = visionMarkerPositions(sourceSnapshot);
    const key = Array.from(data).join(",");
    if (key === visionMarkersKey) return;
    visionMarkersKey = key;
    visionMarkerCount = data.length / 2;
    if (data.byteLength > visionMarkersCapacity) {
      const previous = visionMarkersStorage;
      visionMarkersStorage = storage(gpu, data.byteLength) as StorageBuffer & { destroy(): void };
      visionMarkersCapacity = data.byteLength;
      visionMask.set({ markers: visionMarkersStorage });
      previous.destroy();
    }
    if (data.length > 0) visionMarkersStorage.write(data);
  };
  uploadExploredMask(initialSnapshot.scene.livePlay.explored);
  const initialSceneMarkers = sceneMarkerData(initialSnapshot);
  let sceneMarkersStorage = storage(gpu, Math.max(32, initialSceneMarkers.byteLength)) as StorageBuffer & { destroy(): void };
  let sceneMarkersCapacity = Math.max(32, initialSceneMarkers.byteLength);
  if (initialSceneMarkers.byteLength > 0) sceneMarkersStorage.write(initialSceneMarkers);
  let sceneMarkerCount = initialSceneMarkers.length / 8;
  let sceneMarkersKey = Array.from(initialSceneMarkers).join(",");
  const fogCompositeParams = (hasLights: number) => {
    const sceneSpatial = spatialParams();
    const radianceSpatial = radianceSpatialParams();
    const environment = environmentParams();
    return {
      fog_opacity: plan.fogOpacity,
      has_lights: hasLights,
      target_size: sceneSpatial.target_size,
      target_to_grid_offset: sceneSpatial.target_to_grid_offset,
      pixels_per_grid: sceneSpatial.pixels_per_grid,
      radiance_target_size: radianceSpatial.target_size,
      grid_to_radiance_offset: radianceSpatial.grid_to_target_offset,
      radiance_pixels_per_grid: radianceSpatial.pixels_per_grid,
      ambient_color: environment.ambient_color,
      ambient_intensity: environment.ambient_intensity,
    };
  };
  const radianceKey = (layer: Extract<SceneEngineSnapshot["scene"]["layers"][number], { type: "fog" }>) => JSON.stringify({
    walls: layer.obstructionPolygons,
    lights: layer.lightSources,
    table: view.table,
    display: view.display,
    field: radiance.field,
    cascades: radiance.cascadeCount,
  });
  const cullingKey = (layer: Extract<SceneEngineSnapshot["scene"]["layers"][number], { type: "fog" }>) => JSON.stringify([
    layer.obstructionPolygons,
    layer.lightSources.map((light) => [
      light.position.x, light.position.y,
      light.brightLightDistance, light.dimLightDistance,
    ]),
  ]);
  const lightingKey = (layer: Extract<SceneEngineSnapshot["scene"]["layers"][number], { type: "fog" }>) => JSON.stringify([
    spatialParamsWithCssScale(),
    layer.obstructionPolygons,
    layer.lightSources.map((light) => [
      light.position.x, light.position.y,
      light.brightLightDistance, light.dimLightDistance,
      light.color.r, light.color.g, light.color.b, light.color.a,
    ]),
    plan.showEditorGrid ? 2 : 4,
  ]);
  const fogFeather = effect(gpu, shaders.fogFeather, {
    label: "fog-edge-feather",
    set: {
      fog_mask: fogMaskTarget,
      texture_sampler: linearSampler,
      params: {
        target_size: [renderSize.width, renderSize.height],
        pixels_per_grid: projection.pixelsPerGrid,
        spread_grid: FOG_EDGE_SPREAD_GRID,
      },
    },
  });
  const fogComposite = effect(gpu, shaders.fogComposite, {
    label: "fog-composite",
    set: {
      scene: sceneA,
      fog_mask: featheredFogTarget,
      light: fogEntries[0]?.lightTarget ?? emptyIndirectLightTarget.colors[0],
      indirect_light: emptyIndirectLightTarget.colors[0],
      fog_indirect_light: emptyIndirectLightTarget.colors[1],
      texture_sampler: linearSampler,
      radiance_sampler: nearestSampler,
      params: fogCompositeParams(0),
    },
  });
  const sceneCopy = effect(gpu, shaders.sceneCopy, {
    label: "scene-layer-copy",
    set: { scene: sceneA, texture_sampler: linearSampler },
  });
  const composite = effect(gpu, shaders.composite, {
    label: "editor-composite",
    set: {
      scene: sceneA,
      texture_sampler: linearSampler,
      vision_mask: visionMaskTarget,
      explored_mask: exploredTexture,
      markers: sceneMarkersStorage,
      params: {
        ...spatialParamsWithCssScale(),
        show_editor: plan.showEditorGrid ? 1 : 0,
        show_grid: gridVisible ? 1 : 0,
        ...selectionParams(),
        grid_color: [1, 1, 1, 1],
        grid_opacity: 0.3,
        grid_auto: 1,
        vision_enabled: 0,
        vision_hidden: 0,
        vision_explored: 0,
        explored_origin: [0, 0],
        explored_size_cells: [0, 0],
        explored_cells_per_grid: EXPLORED_CELLS_PER_GRID,
        vision_radius: initialSnapshot.scene.livePlay.visionRadius,
        marker_count: sceneMarkerCount,
      },
    },
  });
  const syncSceneMarkers = (sourceSnapshot: SceneEngineSnapshot) => {
    const data = sceneMarkerData(sourceSnapshot);
    const key = Array.from(data).join(",");
    if (key === sceneMarkersKey) return;
    sceneMarkersKey = key;
    sceneMarkerCount = data.length / 8;
    if (data.byteLength > sceneMarkersCapacity) {
      const previous = sceneMarkersStorage;
      sceneMarkersStorage = storage(gpu, data.byteLength) as StorageBuffer & { destroy(): void };
      sceneMarkersCapacity = data.byteLength;
      composite.set({ markers: sceneMarkersStorage });
      previous.destroy();
    }
    if (data.length > 0) sceneMarkersStorage.write(data);
  };
  const present = effect(gpu, shaders.present, {
    label: "linear-to-display-present",
    set: { linear_scene: compositeTarget, texture_sampler: linearSampler },
  });
  const updateRadianceLayout = (nextSize: readonly [number, number]) => {
    const next = radianceConfig(nextSize, view, radianceScale);
    if (next.field[0] !== radiance.field[0] || next.field[1] !== radiance.field[1]) {
      emptyIndirectLightTarget.resize(next.field);
      for (const entry of fogEntries) {
        entry.indirectTarget.resize(next.field);
        entry.radianceKey = "";
      }
    }
    if (next.atlas[0] !== radiance.atlas[0] || next.atlas[1] !== radiance.atlas[1]) {
      radianceCascades[0].resize(next.atlas);
      radianceCascades[1].resize(next.atlas);
    }
    radiance = next;
  };

  return {
    lightFormat: "rgba16float",
    sampleCount: 4,
    get estimatedTargetBytes() {
      const [width, height] = destination.size;
      const [fieldWidth, fieldHeight] = radiance.field;
      const [atlasWidth, atlasHeight] = radiance.atlas;
      return width * height * (120 + 8 * fogEntries.length)
        + fieldWidth * fieldHeight * 16 * (fogEntries.length + 1)
        + atlasWidth * atlasHeight * 8 * 2;
    },
    get effectResourceCount() {
      return effectEntries.length;
    },
    get effectGeometryResourceCount() {
      return effectEntries.reduce((count, entry) => count + entry.geometries.length, 0);
    },
    async effectEmissionDiagnostics(time = lastTransitionTime ?? 0) {
      return Promise.all(effectEntries.filter(isEmitterEntry).map(async (entry) => {
        const [diagnostic, contextData] = await Promise.all([
          entry.emitter.readDiagnostics(time),
          entry.contextStorage?.read(),
        ]);
        const contexts = contextData ? new DataView(contextData) : null;
        return {
          layerId: entry.layerId,
          effectId: entry.effectId,
          currentRate: diagnostic.currentRate,
          targetRate: diagnostic.targetRate,
          liveParticles: diagnostic.liveParticleCount,
          capacity: entry.emitter.capacity,
          emissionSequence: diagnostic.emissionSequence,
          particleLifetime: diagnostic.particleLifetime,
          liveParticleLifetimes: diagnostic.particles
            .filter((particle) => particle.alive && time >= particle.spawnTime && time < particle.spawnTime + particle.lifetime)
            .map((particle) => particle.lifetime),
          liveParticleRecords: diagnostic.particles
            .flatMap((particle, index) => particle.alive && time >= particle.spawnTime && time < particle.spawnTime + particle.lifetime ? [{
              slotIndex: index,
              initializationSeed: particle.initializationSeed,
              spawnTime: particle.spawnTime,
              lifetime: particle.lifetime,
              contextInitializationSeed: contexts?.getUint32(index * entry.contextBytes, true) ?? 0,
              contextPoint: contexts ? [
                contexts.getFloat32(index * entry.contextBytes + 8, true),
                contexts.getFloat32(index * entry.contextBytes + 12, true),
              ] as const : [0, 0] as const,
              vanishingPoint: contexts ? [
                contexts.getFloat32(index * entry.contextBytes + 8, true),
                contexts.getFloat32(index * entry.contextBytes + 12, true),
              ] as const : [0, 0] as const,
            }] : []),
          particleContextRecords: contexts ? diagnostic.particles.map((particle, index) => ({
            slotIndex: index,
            particleInitializationSeed: particle.initializationSeed,
            initialized: contexts.getUint32(index * entry.contextBytes + 4, true) !== 0,
            contextInitializationSeed: contexts.getUint32(index * entry.contextBytes, true),
            contextPoint: [
              contexts.getFloat32(index * entry.contextBytes + 8, true),
              contexts.getFloat32(index * entry.contextBytes + 12, true),
            ] as const,
            vanishingPoint: [
              contexts.getFloat32(index * entry.contextBytes + 8, true),
              contexts.getFloat32(index * entry.contextBytes + 12, true),
            ] as const,
          })) : [],
        };
      }));
    },
    hasAnimationDemand() {
      return hasEffectAnimationDemand(effectTransitions)
        || effectEntries.some((entry) => isEmitterEntry(entry) && entry.emitter.hasAnimationDemand(lastTransitionTime ?? 0))
        || assetEntries.some((entry) => {
          if (!entry.source) return false;
          const asset = snapshot.scene.assets.find((candidate) => candidate.id === entry.id);
          if (!asset?.visible) return false;
          const layer = snapshot.scene.layers.find((candidate) => candidate.id === asset.layerId);
          return Boolean(layer?.visible) && (entry.source.hasAnimationDemand?.() ?? true);
        });
    },
    async prewarm() {
      await Promise.all([
        ...assetEntries.map((entry) => entry.drawable.compile(signature(sceneA))),
        ...fogEntries.flatMap((entry) => [entry.fog, entry.clear].filter((item): item is Draw => item !== undefined))
          .map((drawable) => drawable.compile(signature(fogMaskTarget))),
        ...fogEntries.flatMap((entry) => entry.lightEffects.map((light) => light.drawable.compile(signature(entry.lightTarget)))),
        ...fogEntries.flatMap((entry) => entry.radianceCascadeEffects).map((drawable) => drawable.compile(signature(radianceCascades[0]))),
        ...fogEntries.flatMap((entry) => entry.radianceResolveEffect ? [entry.radianceResolveEffect] : []).map((drawable) => drawable.compile(signature(emptyIndirectLightTarget))),
        ...effectEntries.flatMap(compileEffectEntry),
        ...(plan.showEditorGrid
          ? [
              ...fogEntries.flatMap((entry) => [entry.fogGuide, entry.clearGuide, ...entry.wallGuides.map((guide) => guide.drawable), entry.handles].filter((item): item is Draw => item !== undefined)),
              ...fogEntries.flatMap((entry) => entry.lightGuides),
              ...effectEntries.flatMap((entry) => [entry.guide, entry.handles].filter((item): item is Draw => item !== undefined)),
            ].map((drawable) => drawable.compile(signature(compositeTarget)))
          : []),
        fogComposite.compile(signature(sceneB)),
        fogFeather.compile(signature(featheredFogTarget)),
        sceneCopy.compile(signature(sceneB)),
        composite.compile(signature(compositeTarget)),
        visionMask.compile(signature(visionMaskTarget)),
        present.compile(signature(destination)),
      ]);
      await gpu.settled();
    },
    async replaceAssets(nextSnapshot, uploads) {
      let nextEntries: AssetDrawEntry[] = [];
      try {
        nextEntries = createAssetEntries(nextSnapshot, uploads);
        await Promise.all(nextEntries.map((entry) => entry.drawable.compile(signature(sceneA))));
        await gpu.settled();
      } catch (error) {
        nextEntries.forEach(disposeAssetEntry);
        throw error;
      }
      const previousEntries = assetEntries;
      assetEntries = nextEntries;
      snapshot = nextSnapshot;
      previousEntries.forEach(disposeAssetEntry);
    },
    async replaceFog(nextSnapshot) {
      const nextWalls = createVisionWallStorage(nextSnapshot);
      const nextEntries = createFogEntries(nextSnapshot);
      await Promise.all(nextEntries.flatMap((entry) => [entry.fog, entry.clear].filter((item): item is Draw => item !== undefined))
        .map((drawable) => drawable.compile(signature(fogMaskTarget))));
      await Promise.all(nextEntries.flatMap((entry) => entry.lightEffects.map((light) => light.drawable.compile(signature(entry.lightTarget)))));
      await Promise.all(nextEntries.flatMap((entry) => entry.radianceCascadeEffects).map((drawable) => drawable.compile(signature(radianceCascades[0]))));
      await Promise.all(nextEntries.flatMap((entry) => entry.radianceResolveEffect ? [entry.radianceResolveEffect] : []).map((drawable) => drawable.compile(signature(emptyIndirectLightTarget))));
      if (plan.showEditorGrid) {
        await Promise.all([
          ...nextEntries.flatMap((entry) => [entry.fogGuide, entry.clearGuide, ...entry.wallGuides.map((guide) => guide.drawable), entry.handles].filter((item): item is Draw => item !== undefined)),
          ...nextEntries.flatMap((entry) => entry.lightGuides),
        ].map((drawable) => drawable.compile(signature(compositeTarget))));
      }
      const previousWalls = visionWalls;
      visionWalls = nextWalls;
      visionMask.set({ segments: visionWalls.buffer });
      await visionMask.compile(signature(visionMaskTarget));
      await gpu.settled();
      const previousEntries = fogEntries;
      fogEntries = nextEntries;
      snapshot = nextSnapshot;
      previousEntries.forEach(disposeFogEntry);
      previousWalls.buffer.destroy();
    },
    async replaceEffects(nextSnapshot) {
      if (nextSnapshot.scene.id !== effectsSceneId) {
        const nextTransitions = createInitialEffectTransitions(nextSnapshot.scene);
        const nextEntries = nextTransitions.entries.flatMap((transition) => {
          if (transition.progress <= 0 && transition.target <= 0) return [];
          const entry = createEffectEntry(transition.layerId, transition.effect, true);
          return entry ? [entry] : [];
        });
        try {
          await Promise.all(nextEntries.flatMap((entry) => [
            ...compileEffectEntry(entry),
            ...(plan.showEditorGrid ? [entry.guide, entry.handles]
              .filter((item): item is Draw => item !== undefined)
              .map((item) => item.compile(signature(compositeTarget))) : []),
          ]));
          await gpu.settled();
        } catch (error) {
          nextEntries.forEach(disposeEffectEntry);
          throw error;
        }
        const previousEntries = effectEntries;
        effectEntries = nextEntries;
        effectTransitions = nextTransitions;
        effectsSceneId = nextSnapshot.scene.id;
        snapshot = nextSnapshot;
        previousEntries.forEach(disposeEffectEntry);
        return;
      }
      const nextTransitions = reconcileEffectTransitions(effectTransitions, nextSnapshot.scene);
      const replacedEntries: EffectDrawEntry[] = [];
      const nextEntries = nextTransitions.entries.flatMap((transition) => {
        const geometryKey = effectDrawGeometryKey(transition.effect);
        const existing = effectEntries.find((entry) =>
          entry.layerId === transition.layerId && entry.effectId === transition.effect.id && entry.geometryKey === geometryKey
        );
        if (existing) {
          if (isParticleEntry(existing) && isParticleEffect(transition.effect)) {
            const definition = effectRendererDefinition(transition.effect);
            if (definition.family !== "particle") throw new Error(`Effect '${transition.effect.kind}' does not match its renderer definition`);
            const density = Math.min(Math.max(transition.effect.density, 0), definition.maxDensity) * plan.particleDensityScale;
            const emitterGeometry = effectEmitterGeometry(transition.effect);
            const visibleFraction = emitterGeometry.boundsArea > 0 ? emitterGeometry.polygonArea / emitterGeometry.boundsArea : 0;
            existing.emissionRate = visibleFraction > 0 ? density * emitterGeometry.polygonArea / visibleFraction : 0;
            existing.particleLifetime = definition.particleLifetime(transition.effect.speed);
          }
          return [existing];
        }
        if (transition.progress <= 0 && transition.target <= 0) return [];
        const created = createEffectEntry(transition.layerId, transition.effect);
        if (!created) return [];
        replacedEntries.push(created);
        return [created];
      });
      try {
        await Promise.all(replacedEntries.flatMap((entry) => [
          ...compileEffectEntry(entry),
          ...(plan.showEditorGrid ? [entry.guide, entry.handles]
            .filter((item): item is Draw => item !== undefined)
            .map((item) => item.compile(signature(compositeTarget))) : []),
        ]));
        await gpu.settled();
      } catch (error) {
        replacedEntries.forEach(disposeEffectEntry);
        throw error;
      }
      const previousEntries = effectEntries;
      effectEntries = nextEntries;
      effectTransitions = nextTransitions;
      snapshot = nextSnapshot;
      const replaced = previousEntries.filter((entry) => !nextEntries.includes(entry));
      replaced.forEach(disposeEffectEntry);
    },
    async render(time) {
      const previousTransitions = effectTransitions;
      const delta = lastTransitionTime === undefined ? 0 : Math.max(0, time - lastTransitionTime);
      lastTransitionTime = time;
      for (const entry of effectEntries.filter(isEmitterEntry)) {
        const transition = effectTransitions.entries.find((candidate) => candidate.layerId === entry.layerId && candidate.effect.id === entry.effectId);
        const targetRate = transition?.target === 1 ? entry.emissionRate : 0;
        if (entry.steadyStatePending) {
          if (entry.emitter.particleLifetime !== entry.particleLifetime) {
            entry.emitter.retimeParticleLifetime(entry.particleLifetime, time);
          }
          entry.emitter.initializeSteadyState(time, targetRate);
          entry.targetEmissionRate = targetRate;
          entry.steadyStatePending = false;
        } else {
          if (entry.emitter.particleLifetime !== entry.particleLifetime) {
            entry.emitter.retimeParticleLifetime(entry.particleLifetime, time);
          }
          if (entry.targetEmissionRate !== targetRate) {
            entry.emitter.setEmissionRate(targetRate, time);
            entry.targetEmissionRate = targetRate;
          }
          entry.emitter.advance(time);
        }
        if (entry.family === "particle") {
          const context = entry.definition.context;
          if (entry.contextInitializer && context) {
            entry.contextInitializer.set({ params: context.params(view.table, view.display, entry.emitter.capacity) })
              .dispatch(Math.ceil(entry.emitter.capacity / 64));
          }
        }
      }
      const retainedEmitterKeys = new Set(effectEntries
        .filter((entry): entry is ParticleEffectDrawEntry => isEmitterEntry(entry) && entry.emitter.hasAnimationDemand(time))
        .map((entry) => `${entry.layerId}\0${entry.effectId}`));
      effectTransitions = advanceEffectTransitions(effectTransitions, delta, retainedEmitterKeys);
      const activeTransitionKeys = new Set(effectTransitions.entries
        .filter((transition) => {
          const entry = effectEntries.find((candidate) => candidate.layerId === transition.layerId && candidate.effectId === transition.effect.id);
          return transition.target > 0 || transition.progress > 0 || Boolean(entry && isEmitterEntry(entry) && entry.emitter.hasAnimationDemand(time));
        })
        .map((entry) => `${entry.layerId}\0${entry.effect.id}`));
      const retiringEntries = effectEntries.filter((entry) => !activeTransitionKeys.has(`${entry.layerId}\0${entry.effectId}`));
      const nextRadianceKeys = new Map<string, string>();
      const nextLightingKeys = new Map<string, string>();
      const nextCullingKeys = new Map<string, string>();
      for (const entry of assetEntries) {
        const asset = snapshot.scene.assets.find((candidate) => candidate.id === entry.id);
        if (!asset) continue;
        if (entry.source) {
          const layer = snapshot.scene.layers.find((candidate) => candidate.id === asset.layerId);
          const visible = asset.visible && Boolean(layer?.visible);
          entry.source.setVisible?.(visible);
          entry.source.setVolume?.(asset.volume ?? 1);
          if (visible) entry.source.update?.(gpu, entry.texture);
        }
        entry.drawable.set({ params: assetParams(asset) });
      }
      for (const entry of fogEntries) {
        const layer = snapshot.scene.layers.find((candidate) => candidate.id === entry.layerId);
        if (layer?.type !== "fog") continue;
        const nextRadianceKey = radianceKey(layer);
        nextRadianceKeys.set(entry.layerId, nextRadianceKey);
        nextLightingKeys.set(entry.layerId, lightingKey(layer));
        const nextCullingKey = cullingKey(layer);
        nextCullingKeys.set(entry.layerId, nextCullingKey);
        if (entry.cullingKey !== nextCullingKey) {
          for (let index = 0; index < layer.lightSources.length; index++) {
            const light = layer.lightSources[index];
            const lightEntry = entry.lightEffects[index];
            if (!lightEntry) continue;
            const culledSegments = cullWallSegmentsForLight(entry.segmentData, light);
            if (culledSegments.byteLength > lightEntry.segmentCapacity) {
              const previousStorage = lightEntry.segmentStorage;
              lightEntry.segmentStorage = storage(gpu, culledSegments.byteLength) as StorageBuffer & { destroy(): void };
              lightEntry.segmentCapacity = culledSegments.byteLength;
              lightEntry.drawable.set({ segments: lightEntry.segmentStorage });
              previousStorage.destroy();
            }
            if (culledSegments.byteLength > 0) lightEntry.segmentStorage.write(culledSegments);
            lightEntry.segmentCount = culledSegments.length / 4;
          }
          entry.cullingKey = nextCullingKey;
        }
        if (entry.radianceKey !== nextRadianceKey && layer.lightSources.length > 0) {
          entry.lightStorage.write(radianceLightData(layer.lightSources));
        }
        entry.fog?.set({ params: { ...spatialParams(), fog_value: 1 } });
        entry.clear?.set({ params: { ...spatialParams(), fog_value: 0 } });
        entry.fogGuide?.set({ params: { ...spatialParams(), color: [0.82, 0.2, 0.95, 0.9] } });
        entry.clearGuide?.set({ params: { ...spatialParams(), color: [0.12, 0.68, 1, 0.9] } });
        for (const wallGuide of entry.wallGuides) {
          wallGuide.drawable.set({ params: { ...spatialParams(), color: wallGuide.color } });
        }
        const handleSelection = snapshot.selectedFogPolygon;
        const selectedHandlePolygon = handleSelection?.collection === "wall"
          ? layer.obstructionPolygons[handleSelection.polygonIndex]
          : undefined;
        entry.handles?.set({
          params: {
            ...spatialParamsWithCssScale(),
            color: handleSelection?.collection === "fog"
              ? [0.82, 0.2, 0.95, 1]
              : handleSelection?.collection === "clear"
                ? [0.12, 0.68, 1, 1]
                : selectedHandlePolygon
                  ? [...obstructionGuideColor(obstructionGuideGroup(selectedHandlePolygon.kind ?? "wall", selectedHandlePolygon.open === true)).slice(0, 3), 1]
                  : [1.0, 0.58, 0.12, 1],
          },
        });
        layer.lightSources.forEach((light, index) => {
          const lightEntry = entry.lightEffects[index];
          lightEntry?.drawable.set({ params: {
            ...spatialParamsWithCssScale(),
            light_position: [light.position.x, light.position.y],
            bright_distance: light.brightLightDistance,
            dim_distance: light.dimLightDistance,
            segment_count: lightEntry.segmentCount,
            shadow_sample_count: plan.showEditorGrid ? 2 : 4,
            color: [light.color.r / 255, light.color.g / 255, light.color.b / 255, 1],
            energy: light.color.a / 255,
          } });
          entry.lightGuides[index]?.set({ params: {
            ...spatialParamsWithCssScale(),
            position: [light.position.x, light.position.y],
            bright_distance: light.brightLightDistance,
            dim_distance: light.dimLightDistance,
            color: [light.color.r / 255, light.color.g / 255, light.color.b / 255, 1],
            energy: light.color.a / 255,
            selected: snapshot.selectedLight?.layerId === layer.id && snapshot.selectedLight.lightIndex === index ? 1 : 0,
          } });
        });
      }
      let activeScene: Target = sceneA;
      let alternateScene: Target = sceneB;
      const environment = environmentParams();
      const livePlay = snapshot.scene.livePlay;
      const explored = livePlay.explored;
      uploadExploredMask(explored);
      syncSceneMarkers(snapshot);
      syncVisionMarkers(snapshot);
      composite.set({
        params: {
          ...spatialParamsWithCssScale(),
          show_editor: plan.showEditorGrid ? 1 : 0,
          show_grid: gridVisible ? 1 : 0,
          ...selectionParams(),
          grid_color: environment.grid_color,
          grid_opacity: environment.grid_opacity,
          grid_auto: environment.grid_auto,
          vision_enabled: livePlay.active ? 1 : 0,
          vision_hidden: plan.showEditorGrid ? 0.22 : 0.0,
          vision_explored: plan.showEditorGrid ? 0.6 : 0.32,
          explored_origin: explored ? [explored.originX, explored.originY] : [0, 0],
          explored_size_cells: explored ? [explored.columns, explored.rows] : [0, 0],
          explored_cells_per_grid: explored ? explored.cellsPerGrid : EXPLORED_CELLS_PER_GRID,
          vision_radius: livePlay.visionRadius,
          marker_count: sceneMarkerCount,
        },
      });
      const currentOperations = new Map(compileSceneLayerOperations(snapshot.scene).map((operation) => [operation.layerId, operation]));
      const operations: SceneLayerOperation[] = [];
      for (const layerId of effectTransitions.layerOrder) {
        const current = currentOperations.get(layerId);
        const transitions = effectTransitions.entries.filter((transition) => {
          if (transition.layerId !== layerId) return false;
          const entry = effectEntries.find((candidate) => candidate.layerId === layerId && candidate.effectId === transition.effect.id);
          return transition.target > 0 || transition.progress > 0 || Boolean(entry && isEmitterEntry(entry) && entry.emitter.hasAnimationDemand(time));
        });
        if (current?.type !== "effects" && current) {
          operations.push(current);
          continue;
        }
        if (transitions.length === 0) continue;
        const transitionIds = new Set(transitions.map((entry) => entry.effect.id));
        const effectIds = (effectTransitions.effectOrder.get(layerId) ?? []).filter((effectId) => transitionIds.has(effectId));
        operations.push({ type: "effects", layerId, effectIds });
      }
      const updateEffectDrawables = (
        entry: EffectDrawEntry,
        transition: EffectTransitionEntry,
        time: number
      ): readonly Draw[] => {
        if (!entry.drawable) return [];
        if (entry.family === "particle" && isParticleEffect(transition.effect)) {
          entry.drawable.set({ params: particleEffectParams(
            transition.effect,
            time,
            entry.emitterMin,
            entry.emitterMax,
            entry.polygonVertexCount,
          ) });
          return [entry.drawable];
        }
        if (entry.family === "procedural-cloud" && transition.effect.kind === "cloud") {
          entry.drawable.set({ params: cloudEffectParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
            entry.polygonVertexCount,
          ) });
          return [entry.drawable];
        }
        if (entry.family === "procedural-pool" && (transition.effect.kind === "acid-pool" || transition.effect.kind === "lava-pool" || transition.effect.kind === "ice-field" || transition.effect.kind === "creeping-vines" || transition.effect.kind === "underwater-caustics" || transition.effect.kind === "spider-webs" || transition.effect.kind === "vortex")) {
          entry.drawable.set({ params: proceduralPoolEffectParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
            entry.polygonVertexCount,
          ) });
          return [entry.drawable];
        }
        if (entry.family === "procedural-background" && (transition.effect.kind === "heat-shimmer" || transition.effect.kind === "rgb-shift")) {
          entry.drawable.set({ params: backgroundEffectParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
            entry.polygonVertexCount,
          ) });
          return [entry.drawable];
        }
        if (entry.family === "procedural-point" && transition.effect.kind === "portal") {
          entry.drawable.set({ params: portalEffectParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
          ) });
          return [entry.drawable];
        }
        if (entry.family === "procedural-path" && transition.effect.kind === "wall-of-fire") {
          entry.glowDrawable?.set({ params: wallOfFireGlowParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
          ) });
          entry.drawable.set({ params: wallOfFireParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
          ) });
          return entry.glowDrawable ? [entry.glowDrawable, entry.drawable] : [entry.drawable];
        }
        if (entry.family === "procedural-path" && transition.effect.kind === "arc-lightning") {
          entry.drawable.set({ params: arcLightningEffectParams(
            transition.effect,
            time,
            effectTransitionIntensity(transition.progress),
          ) });
          return [entry.drawable];
        }
        return [];
      };
      const refreshedRadiance: FogDrawEntry[] = [];
      const refreshedLighting: FogDrawEntry[] = [];
      const submitted = frame(gpu, (currentFrame) => {
        currentFrame.pass({ target: activeScene, clear: [0, 0, 0, 1] }, () => undefined);
        for (const operation of operations) {
          if (operation.type === "assets") {
            sceneCopy.set({ scene: activeScene });
            currentFrame.pass({ target: alternateScene, clear: [0, 0, 0, 1] }, (pass) => {
              pass.draw(sceneCopy);
              for (const assetId of operation.assetIds) {
                const asset = snapshot.scene.assets.find((candidate) => candidate.id === assetId);
                if (!asset?.visible) continue;
                const entry = assetEntries.find((candidate) => candidate.id === assetId);
                if (entry) pass.draw(entry.drawable);
              }
            });
            [activeScene, alternateScene] = [alternateScene, activeScene];
            continue;
          }
          if (operation.type === "effects") {
            const layerEntries = operation.effectIds.flatMap((effectId) => {
              const transition = effectTransitions.entries.find((entry) => entry.layerId === operation.layerId && entry.effect.id === effectId);
              const entry = effectEntries.find((candidate) => candidate.layerId === operation.layerId && candidate.effectId === effectId);
              return transition && entry?.drawable ? [{ transition, entry }] : [];
            });
            const hasBackgroundEffect = layerEntries.some(({ entry }) => entry.family === "procedural-background");
            if (!hasBackgroundEffect) {
              sceneCopy.set({ scene: activeScene });
              currentFrame.pass({ target: alternateScene, clear: [0, 0, 0, 1] }, (pass) => {
                pass.draw(sceneCopy);
                for (const { transition, entry } of layerEntries) {
                  for (const drawable of updateEffectDrawables(entry, transition, time)) pass.draw(drawable);
                }
              });
              [activeScene, alternateScene] = [alternateScene, activeScene];
            } else {
              // Background-sampling effects read the scene composed so far. Render each effect
              // into the alternate target while sampling the current target, then ping-pong.
              for (const { transition, entry } of layerEntries) {
                sceneCopy.set({ scene: activeScene });
                if (entry.family === "procedural-background") entry.drawable!.set({ scene: activeScene });
                const draws = updateEffectDrawables(entry, transition, time);
                currentFrame.pass({ target: alternateScene, clear: [0, 0, 0, 1] }, (pass) => {
                  pass.draw(sceneCopy);
                  for (const drawable of draws) pass.draw(drawable);
                });
                [activeScene, alternateScene] = [alternateScene, activeScene];
              }
            }
            continue;
          }
          const entry = fogEntries.find((candidate) => candidate.layerId === operation.layerId);
          currentFrame.pass({ target: fogMaskTarget, clear: [0, 0, 0, 1] }, (pass) => {
            if (entry?.fog) pass.draw(entry.fog);
            if (entry?.clear) pass.draw(entry.clear);
          });
          fogFeather.set({
            params: {
              target_size: [renderSize.width, renderSize.height],
              pixels_per_grid: projection.pixelsPerGrid,
              spread_grid: FOG_EDGE_SPREAD_GRID,
            },
          });
          currentFrame.pass({ target: featheredFogTarget, clear: [0, 0, 0, 1] }, fogFeather);
          if (entry) {
            const refreshLighting = entry.lightingKey !== nextLightingKeys.get(entry.layerId);
            if (refreshLighting) {
              refreshedLighting.push(entry);
              currentFrame.pass({ target: entry.lightTarget, clear: [0, 0, 0, 0] }, (pass) => {
                for (const light of entry.lightEffects) pass.draw(light.drawable);
              });
            }
          }
          const hasIndirect = Boolean(entry?.lightEffects.length && entry.wallSegmentCount);
          const refreshRadiance = Boolean(!snapshot.previewActive && entry && entry.radianceKey !== nextRadianceKeys.get(entry.layerId));
          if (refreshRadiance && entry) {
            refreshedRadiance.push(entry);
            currentFrame.pass({ target: entry.indirectTarget, clear: [0, 0, 0, 0] }, () => undefined);
          }
          if (refreshRadiance && hasIndirect && entry && entry.radianceResolveEffect) {
            const lowSpatial = radianceSpatialParams();
            let cascadeRead = radianceCascades[1];
            let cascadeWrite = radianceCascades[0];
            for (let cascade = radiance.cascadeCount - 1; cascade >= 0; cascade--) {
              const cascadeEffect = entry.radianceCascadeEffects[cascade];
              cascadeEffect?.set({
                params: {
                  state: [cascade, cascade < radiance.cascadeCount - 1 ? 1 : 0, 0, 0],
                  field_size: radiance.field,
                  target_to_grid_offset: lowSpatial.target_to_grid_offset,
                  pixels_per_grid: lowSpatial.pixels_per_grid,
                  segment_count: entry.wallSegmentCount,
                  light_count: entry.lightEffects.length,
                  bounce_gain: WALL_BOUNCE_GAIN,
                },
                upper_tex: cascadeRead,
              });
              if (cascadeEffect) currentFrame.pass({ target: cascadeWrite, clear: [0, 0, 0, 0] }, cascadeEffect);
              [cascadeRead, cascadeWrite] = [cascadeWrite, cascadeRead];
            }
            entry.radianceResolveEffect.set({
              cascade_tex: cascadeRead,
              params: {
                field_size: radiance.field,
                target_to_grid_offset: lowSpatial.target_to_grid_offset,
                pixels_per_grid: lowSpatial.pixels_per_grid,
                segment_count: entry.wallSegmentCount,
                light_count: entry.lightEffects.length,
              },
            });
            currentFrame.pass({ target: entry.indirectTarget, clear: false }, entry.radianceResolveEffect);
          }
          fogComposite.set({
            scene: activeScene,
            light: entry?.lightTarget ?? emptyIndirectLightTarget.colors[0],
            indirect_light: entry?.indirectTarget.colors[0] ?? emptyIndirectLightTarget.colors[0],
            fog_indirect_light: entry?.indirectTarget.colors[1] ?? emptyIndirectLightTarget.colors[1],
            params: fogCompositeParams(entry?.lightEffects.length ? 1 : 0),
          });
          currentFrame.pass({ target: alternateScene, clear: [0, 0, 0, 1] }, fogComposite);
          [activeScene, alternateScene] = [alternateScene, activeScene];
        }
        if (livePlay.active) {
          visionMask.set({
            segments: visionWalls.buffer,
            markers: visionMarkersStorage,
            params: visionMaskParams(livePlay, plan.showEditorGrid ? 2 : 4),
          });
          currentFrame.pass({ target: visionMaskTarget, clear: [0, 0, 0, 0] }, visionMask);
        }
        composite.set({
          scene: activeScene,
          vision_mask: visionMaskTarget,
          explored_mask: exploredTexture,
          markers: sceneMarkersStorage,
        });
        currentFrame.pass({ target: compositeTarget, clear: [0, 0, 0, 1] }, (pass) => {
          pass.draw(composite);
          if (plan.showEditorGrid) {
            for (const entry of fogEntries) {
              if (!snapshot.scene.layers.some((layer) => layer.id === entry.layerId && layer.visible)) continue;
              if (entry.fogGuide) pass.draw(entry.fogGuide);
              if (entry.clearGuide) pass.draw(entry.clearGuide);
              for (const wallGuide of entry.wallGuides) pass.draw(wallGuide.drawable);
              if (entry.handles) pass.draw(entry.handles);
              for (const light of entry.lightGuides) pass.draw(light);
            }
            for (const entry of effectEntries) {
              const transition = effectTransitions.entries.find((candidate) => candidate.layerId === entry.layerId && candidate.effect.id === entry.effectId);
              if (!transition?.present || !transition.effect.visible) continue;
              const layer = snapshot.scene.layers.find((candidate) => candidate.id === entry.layerId);
              if (layer?.type !== "effects" || !layer.visible) continue;
              const selected = snapshot.selectedEffect?.layerId === entry.layerId && snapshot.selectedEffect.effectId === entry.effectId;
              const cursor = snapshot.effectCursorPoint;
              const lastVertex = transition.effect.kind === "portal" ? undefined : transition.effect.vertices.at(-1);
              const drawing = Boolean(snapshot.effectDrawingActive && cursor && (transition.effect.kind === "portal" || (lastVertex && cursor.x === lastVertex.x && cursor.y === lastVertex.y)));
              entry.guide?.set({ params: { ...spatialParams(), color: drawing ? entry.definition.drawingGuideColor : selected ? entry.definition.selectedGuideColor : entry.definition.guideColor } });
              entry.handles?.set({ params: { ...spatialParamsWithCssScale(), color: drawing ? entry.definition.drawingHandleColor : entry.definition.handleColor } });
              if (entry.guide) pass.draw(entry.guide);
              if ((selected || drawing) && entry.handles) pass.draw(entry.handles);
            }
          }
        });
        currentFrame.pass({ target: destination, clear: [0, 0, 0, 1] }, present);
      });
      await submitted.done;
      for (const entry of refreshedLighting) {
        entry.lightingKey = nextLightingKeys.get(entry.layerId) ?? "";
      }
      for (const entry of refreshedRadiance) {
        entry.radianceKey = nextRadianceKeys.get(entry.layerId) ?? "";
      }
      if (previousTransitions !== effectTransitions && retiringEntries.length > 0) {
        effectEntries = effectEntries.filter((entry) => !retiringEntries.includes(entry));
        retiringEntries.forEach(disposeEffectEntry);
      }
    },
    resize(nextSize) {
      renderSize = { width: nextSize[0], height: nextSize[1] };
      projection = compileProjection(view, renderSize);
      sceneA.resize(nextSize);
      sceneB.resize(nextSize);
      fogMaskTarget.resize(nextSize);
      featheredFogTarget.resize(nextSize);
      for (const entry of fogEntries) entry.lightTarget.resize(nextSize);
      compositeTarget.resize(nextSize);
      visionMaskTarget.resize(nextSize);
      updateRadianceLayout(nextSize);
    },
    setGridVisible(visible) {
      gridVisible = visible;
    },
    setTableEditing(editing) {
      tableEditing = editing;
    },
    setSnapshot(nextSnapshot) {
      effectTransitions = reconcileEffectTransitions(effectTransitions, nextSnapshot.scene);
      snapshot = nextSnapshot;
    },
    setView(nextView) {
      view = nextView;
      projection = compileProjection(view, renderSize);
      perspective = compileEffectPerspective(view.table, view.display);
      updateRadianceLayout([renderSize.width, renderSize.height]);
    },
    dispose() {
      assetEntries.forEach(disposeAssetEntry);
      assetEntries = [];
      effectEntries.forEach(disposeEffectEntry);
      effectEntries = [];
      fogEntries.forEach(disposeFogEntry);
      fogEntries = [];
      fogFeather.dispose();
      fogComposite.dispose();
      sceneCopy.dispose();
      composite.dispose();
      visionMask.dispose();
      present.dispose();
      exploredTexture.destroy();
      visionWalls.buffer.destroy();
      visionMarkersStorage.destroy();
      sceneMarkersStorage.destroy();
      destroyTarget(sceneA);
      destroyTarget(sceneB);
      destroyTarget(fogMaskTarget);
      destroyTarget(featheredFogTarget);
      destroyTarget(compositeTarget);
      destroyTarget(visionMaskTarget);
      destroyTarget(radianceCascades[0]);
      destroyTarget(radianceCascades[1]);
      destroyTarget(emptyIndirectLightTarget);
    },
  };
}
