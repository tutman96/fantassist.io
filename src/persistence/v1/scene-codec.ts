import { parse, type Type } from "protobufjs";

import type { V1Scene, V1SceneExport, V1SceneExportFile } from "./types";

const SOURCE = `
syntax = "proto3";
message Scene { string id = 1; string name = 2; uint64 version = 3; TableOptions table = 4; repeated Layer layers = 5; SceneEnvironment environment = 6; LivePlayState livePlay = 7; }
message LivePlayState { bool active = 1; optional double visionRadius = 2; ExploredMask explored = 3; }
message ExploredMask { sint32 originX = 1; sint32 originY = 2; uint32 columns = 3; uint32 rows = 4; bytes cells = 5; optional uint32 cellsPerGrid = 6; }
message TableOptions { bool displayGrid = 1; Vector2d offset = 2; double rotation = 3; double scale = 4; }
message SceneEnvironment { GridAppearance grid = 1; AmbientLight ambient = 2; }
message GridAppearance {
  Color color = 1;
  optional double opacity = 2;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message AmbientLight {
  Color color = 1;
  optional double intensity = 2;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message Vector2d { double x = 1; double y = 2; }
message Size { double width = 1; double height = 2; }
message Layer {
  reserved 3;
  oneof layerType { AssetLayer assetLayer = 1; FogLayer fogLayer = 2; EffectsLayer effectsLayer = 4; MarkerLayer markerLayer = 5; }
  enum LayerType { ASSETS = 0; FOG = 1; reserved 2; EFFECTS = 3; MARKERS = 4; }
}
message MarkerLayer {
  string id = 1; string name = 3; bool visible = 4; Layer.LayerType type = 5; repeated Marker markers = 6;
  message Marker {
    string id = 1; string name = 2; Vector2d position = 3;
    optional Color color = 4; optional bool visionEnabled = 5;
    message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
  }
}
message AssetLayer {
  string id = 1; string name = 3; bool visible = 4; Layer.LayerType type = 5; map<string, Asset> assets = 6;
  message Asset {
    string id = 1;
    enum AssetType { IMAGE = 0; VIDEO = 1; }
    AssetType type = 2; Size size = 3; AssetTransform transform = 4;
    message AssetTransform { double x = 1; double y = 2; double rotation = 3; double width = 4; double height = 5; }
    optional AssetCalibration calibration = 5;
    message AssetCalibration { float xOffset = 1; float yOffset = 2; float ppiX = 3; float ppiY = 4; }
    optional bool snapToGrid = 6; optional float volume = 7;
  }
}
message FogLayer {
  string id = 1; string name = 3; bool visible = 4; Layer.LayerType type = 5;
  repeated LightSource lightSources = 6;
  message LightSource {
    Vector2d position = 1; float brightLightDistance = 2; float dimLightDistance = 3; Color color = 4;
    string id = 5; string name = 6;
    message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; uint32 a = 4; }
  }
  repeated Polygon obstructionPolygons = 7; repeated Polygon fogPolygons = 8; repeated Polygon fogClearPolygons = 9;
  message Polygon {
    enum PolygonType { FOG = 0; FOG_CLEAR = 1; LIGHT_OBSTRUCTION = 2; }
    enum ObstructionKind { WALL = 0; DOOR = 1; WINDOW = 2; PORTCULLIS = 3; }
    PolygonType type = 1; repeated Vector2d verticies = 2; bool visibleOnTable = 3;
    string id = 4; string name = 5;
    optional ObstructionKind obstructionKind = 6; optional bool open = 7;
  }
}
message EffectsLayer {
  string id = 1; string name = 3; bool visible = 4; Layer.LayerType type = 5; repeated Effect effects = 6;
}
message Effect { oneof effectType { RainEffect rain = 1; EmbersEffect embers = 2; CloudEffect cloud = 3; WallOfFireEffect wallOfFire = 4; AcidPoolEffect acidPool = 5; FirefliesEffect fireflies = 6; LavaPoolEffect lavaPool = 7; IceFieldEffect iceField = 8; VortexEffect vortex = 9; PortalEffect portal = 10; CreepingVinesEffect creepingVines = 11; UnderwaterCausticsEffect underwaterCaustics = 12; HeatShimmerEffect heatShimmer = 13; RgbShiftEffect rgbShift = 14; ArcLightningEffect arcLightning = 15; SpiderWebsEffect spiderWebs = 16; } }
message RainEffect {
  reserved 10;
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double density = 8; double speed = 9; double dropSize = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message EmbersEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double density = 8; double speed = 9; double particleSize = 10;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message FirefliesEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double density = 8; double speed = 9; double particleSize = 10;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message CloudEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double coverage = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message AcidPoolEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; reserved 8; double speed = 9; double scale = 10; double turbulence = 11; double bubbles = 12;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message LavaPoolEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double crust = 8; double speed = 9; double scale = 10; double turbulence = 11;
  double minTemperature = 12; double maxTemperature = 13;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message IceFieldEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double frost = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message VortexEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double swirl = 8; double speed = 9; double eyeSize = 10; double turbulence = 11;
  bool clockwise = 12;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message CreepingVinesEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double growth = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message UnderwaterCausticsEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double intensity = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message HeatShimmerEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double intensity = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message RgbShiftEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double intensity = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message ArcLightningEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double intensity = 8; double speed = 9; double scale = 10; double turbulence = 11; double width = 12;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message SpiderWebsEffect {
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double coverage = 8; double speed = 9; double scale = 10; double turbulence = 11;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message PortalEffect {
  string id = 1; string name = 2; bool visible = 3; Vector2d position = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double radius = 8; double swirl = 9; double rim = 10; double speed = 11; double turbulence = 12;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message WallOfFireEffect {
  reserved 11, 12;
  string id = 1; string name = 2; bool visible = 3; repeated Vector2d vertices = 4; uint32 seed = 5; Color color = 6;
  double opacity = 7; double width = 8; double intensity = 9; double speed = 10; double turbulence = 13;
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message SceneExport {
  Scene scene = 1;
  repeated File files = 2;
  message File { string id = 1; bytes payload = 2; string mediaType = 3; }
}
`;

let types: { scene: Type; sceneExport: Type } | undefined;

function getSceneType(): Type {
  return getTypes().scene;
}

function getSceneExportType(): Type {
  return getTypes().sceneExport;
}

function getTypes() {
  if (!types) {
    const root = parse(SOURCE).root;
    types = { scene: root.lookupType("Scene"), sceneExport: root.lookupType("SceneExport") };
  }
  return types;
}

export function encodeV1Scene(scene: V1Scene): Uint8Array {
  const error = getSceneType().verify(scene);
  if (error) throw new Error(`Invalid v1 scene: ${error}`);
  return getSceneType().encode(getSceneType().fromObject(scene)).finish();
}

export function decodeV1Scene(bytes: Uint8Array): V1Scene {
  const value = getSceneType().toObject(getSceneType().decode(bytes), {
    arrays: true,
    objects: true,
    enums: Number,
    longs: Number,
    bytes: Uint8Array,
  }) as Record<string, unknown>;
  return normalizeScene(value);
}

export function encodeV1SceneExport(sceneExport: V1SceneExport): Uint8Array {
  if (!sceneExport.scene?.id) throw new Error("Invalid v1 scene export: scene id is required");
  const fileIds = new Set<string>();
  for (const file of sceneExport.files) {
    if (!file.id) throw new Error("Invalid v1 scene export: file id is required");
    if (!(file.payload instanceof Uint8Array)) throw new Error(`Invalid v1 scene export: file '${file.id}' has no payload`);
    if (!file.mediaType) throw new Error(`Invalid v1 scene export: file '${file.id}' has no media type`);
    if (fileIds.has(file.id)) throw new Error(`Invalid v1 scene export: duplicate file '${file.id}'`);
    fileIds.add(file.id);
  }
  const error = getSceneExportType().verify(sceneExport);
  if (error) throw new Error(`Invalid v1 scene export: ${error}`);
  return getSceneExportType().encode(getSceneExportType().fromObject(sceneExport)).finish();
}

export function decodeV1SceneExport(bytes: Uint8Array): V1SceneExport {
  let decoded: Record<string, unknown>;
  try {
    decoded = getSceneExportType().toObject(getSceneExportType().decode(bytes), {
      arrays: true,
      objects: true,
      enums: Number,
      longs: Number,
      bytes: Uint8Array,
    }) as Record<string, unknown>;
  } catch (cause) {
    throw new Error("Invalid v1 scene export", { cause });
  }
  const scene = record(decoded.scene);
  if (!scene) throw new Error("Invalid v1 scene export: missing scene");
  const files = array(decoded.files).map(normalizeExportFile);
  const fileIds = new Set<string>();
  for (const file of files) {
    if (fileIds.has(file.id)) throw new Error(`Invalid v1 scene export: duplicate file '${file.id}'`);
    fileIds.add(file.id);
  }
  const normalizedScene = normalizeScene(scene);
  if (!normalizedScene.id) throw new Error("Invalid v1 scene export: scene id is required");
  return { scene: normalizedScene, files };
}

function normalizeExportFile(value: unknown): V1SceneExportFile {
  const file = record(value);
  if (!file) throw new Error("Invalid v1 scene export: malformed file");
  const id = string(file.id);
  const mediaType = string(file.mediaType);
  if (!id) throw new Error("Invalid v1 scene export: file id is required");
  if (!(file.payload instanceof Uint8Array)) throw new Error(`Invalid v1 scene export: file '${id}' has no payload`);
  if (!mediaType) throw new Error(`Invalid v1 scene export: file '${id}' has no media type`);
  return { id, payload: Uint8Array.from(file.payload), mediaType };
}

function normalizeScene(value: Record<string, unknown>): V1Scene {
  const version = number(value.version);
  const table = record(value.table);
  const environment = record(value.environment);
  const livePlay = record(value.livePlay);
  if (!Number.isSafeInteger(version) || version < 0) throw new Error("Scene version must be a nonnegative safe integer");
  return {
    id: string(value.id),
    name: string(value.name),
    version,
    ...(table ? { table: normalizeTable(table) } : {}),
    ...(environment ? { environment: normalizeEnvironment(environment) } : {}),
    ...(livePlay ? { livePlay: normalizeLivePlay(livePlay) } : {}),
    layers: array(value.layers)
      .map(record)
      .filter((layer): layer is Record<string, unknown> => layer !== null)
      .map(normalizeLayer)
      .filter((layer) =>
        layer.assetLayer !== undefined ||
        layer.fogLayer !== undefined ||
        layer.effectsLayer !== undefined ||
        layer.markerLayer !== undefined
      ),
  };
}

function normalizeTable(value: Record<string, unknown>) {
  const offset = record(value.offset);
  return {
    displayGrid: boolean(value.displayGrid),
    ...(offset ? { offset: vector(offset) } : {}),
    rotation: number(value.rotation),
    scale: number(value.scale),
  };
}

function normalizeEnvironment(value: Record<string, unknown>) {
  const grid = record(value.grid);
  const ambient = record(value.ambient);
  return {
    ...(grid ? { grid: normalizeGridAppearance(grid) } : {}),
    ...(ambient ? { ambient: normalizeAmbientLight(ambient) } : {}),
  };
}

function normalizeGridAppearance(value: Record<string, unknown>) {
  const color = record(value.color);
  return {
    ...(color ? { color: rgbColor(color) } : {}),
    ...(has(value, "opacity") ? { opacity: number(value.opacity) } : {}),
  };
}

function normalizeAmbientLight(value: Record<string, unknown>) {
  const color = record(value.color);
  return {
    ...(color ? { color: rgbColor(color) } : {}),
    ...(has(value, "intensity") ? { intensity: number(value.intensity) } : {}),
  };
}

function rgbColor(value: Record<string, unknown>) {
  return { r: number(value.r), g: number(value.g), b: number(value.b) };
}

function normalizeLivePlay(value: Record<string, unknown>) {
  const explored = record(value.explored);
  const normalizedExplored = explored ? normalizeExploredMask(explored) : null;
  return {
    active: boolean(value.active),
    ...(has(value, "visionRadius") ? { visionRadius: number(value.visionRadius) } : {}),
    ...(normalizedExplored ? { explored: normalizedExplored } : {}),
  };
}

function normalizeExploredMask(value: Record<string, unknown>) {
  const columns = number(value.columns);
  const rows = number(value.rows);
  const cellsValue = value.cells;
  const cells = cellsValue instanceof Uint8Array ? Uint8Array.from(cellsValue) : null;
  const cellsPerGrid = has(value, "cellsPerGrid") ? number(value.cellsPerGrid) : undefined;
  if (
    !cells ||
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    columns <= 0 ||
    rows <= 0 ||
    (cellsPerGrid !== undefined && (!Number.isInteger(cellsPerGrid) || cellsPerGrid <= 0 || cellsPerGrid > 64)) ||
    columns * rows > 4_000_000 ||
    columns * rows !== cells.length
  ) return null;
  return {
    originX: number(value.originX),
    originY: number(value.originY),
    columns,
    rows,
    ...(cellsPerGrid !== undefined ? { cellsPerGrid } : {}),
    cells,
  };
}

function normalizeLayer(value: Record<string, unknown>) {
  const assetLayer = record(value.assetLayer);
  const fogLayer = record(value.fogLayer);
  const effectsLayer = record(value.effectsLayer);
  const markerLayer = record(value.markerLayer);
  return {
    ...(markerLayer ? { markerLayer: {
      id: string(markerLayer.id),
      name: string(markerLayer.name),
      visible: boolean(markerLayer.visible),
      type: number(markerLayer.type),
      markers: array(markerLayer.markers).map((item) => {
        const marker = record(item) ?? {};
        const position = record(marker.position);
        const color = record(marker.color);
        const id = string(marker.id);
        const name = string(marker.name);
        return {
          ...(id ? { id } : {}),
          ...(name ? { name } : {}),
          ...(position ? { position: vector(position) } : {}),
          ...(color ? { color: { r: number(color.r), g: number(color.g), b: number(color.b) } } : {}),
          ...(has(marker, "visionEnabled") ? { visionEnabled: boolean(marker.visionEnabled) } : {}),
        };
      }),
    } } : {}),
    ...(assetLayer ? { assetLayer: {
      id: string(assetLayer.id),
      name: string(assetLayer.name),
      visible: boolean(assetLayer.visible),
      type: number(assetLayer.type),
      assets: Object.fromEntries(
        Object.entries(record(assetLayer.assets) ?? {}).map(([key, assetValue]) => {
          const asset = record(assetValue) ?? {};
          const assetSize = record(asset.size);
          const assetTransform = record(asset.transform);
          const assetCalibration = record(asset.calibration);
          return [key, {
            id: string(asset.id),
            type: number(asset.type),
            ...(assetSize ? { size: size(assetSize) } : {}),
            ...(assetTransform ? { transform: transform(assetTransform) } : {}),
            ...(assetCalibration ? { calibration: calibration(assetCalibration) } : {}),
            ...(has(asset, "snapToGrid") ? { snapToGrid: boolean(asset.snapToGrid) } : {}),
            ...(has(asset, "volume") ? { volume: number(asset.volume) } : {}),
          }];
        })
      ),
    } } : {}),
    ...(fogLayer ? { fogLayer: {
      id: string(fogLayer.id),
      name: string(fogLayer.name),
      visible: boolean(fogLayer.visible),
      type: number(fogLayer.type),
      lightSources: array(fogLayer.lightSources).map((item) => {
        const light = record(item) ?? {};
        const color = record(light.color);
        const position = record(light.position);
        const id = string(light.id);
        const name = string(light.name);
        return {
          ...(id ? { id } : {}),
          ...(name ? { name } : {}),
          ...(position ? { position: vector(position) } : {}),
          brightLightDistance: number(light.brightLightDistance),
          dimLightDistance: number(light.dimLightDistance),
          ...(color ? { color: { r: number(color.r), g: number(color.g), b: number(color.b), a: number(color.a) } } : {}),
        };
      }),
      obstructionPolygons: polygons(fogLayer.obstructionPolygons),
      fogPolygons: polygons(fogLayer.fogPolygons),
      fogClearPolygons: polygons(fogLayer.fogClearPolygons),
    } } : {}),
    ...(effectsLayer ? { effectsLayer: {
      id: string(effectsLayer.id),
      name: string(effectsLayer.name),
      visible: boolean(effectsLayer.visible),
      type: number(effectsLayer.type),
      effects: array(effectsLayer.effects).flatMap<import("./types").V1Effect>((item) => {
        const effect = record(item);
        const rain = record(effect?.rain);
        if (rain) return [{ rain: {
          ...normalizeEffect(rain),
          density: number(rain.density),
          speed: number(rain.speed),
          dropSize: number(rain.dropSize),
        } }];
        const embers = record(effect?.embers);
        if (embers) return [{ embers: {
          ...normalizeEffect(embers),
          density: number(embers.density),
          speed: number(embers.speed),
          particleSize: number(embers.particleSize),
        } }];
        const fireflies = record(effect?.fireflies);
        if (fireflies) return [{ fireflies: {
          ...normalizeEffect(fireflies),
          density: number(fireflies.density),
          speed: number(fireflies.speed),
          particleSize: number(fireflies.particleSize),
        } }];
        const cloud = record(effect?.cloud);
        if (cloud) return [{ cloud: {
          ...normalizeEffect(cloud),
          coverage: number(cloud.coverage),
          speed: number(cloud.speed),
          scale: number(cloud.scale),
          turbulence: number(cloud.turbulence),
        } }];
        const acidPool = record(effect?.acidPool);
        if (acidPool) return [{ acidPool: {
          ...normalizeEffect(acidPool),
          bubbles: number(acidPool.bubbles),
          speed: number(acidPool.speed),
          scale: number(acidPool.scale),
          turbulence: number(acidPool.turbulence),
        } }];
        const lavaPool = record(effect?.lavaPool);
        if (lavaPool) return [{ lavaPool: {
          ...normalizeEffect(lavaPool),
          crust: number(lavaPool.crust),
          speed: number(lavaPool.speed),
          scale: number(lavaPool.scale),
          turbulence: number(lavaPool.turbulence),
          minTemperature: number(lavaPool.minTemperature) || 400,
          maxTemperature: number(lavaPool.maxTemperature) || 6000,
        } }];
        const iceField = record(effect?.iceField);
        if (iceField) return [{ iceField: {
          ...normalizeEffect(iceField),
          frost: number(iceField.frost),
          speed: number(iceField.speed),
          scale: number(iceField.scale),
          turbulence: number(iceField.turbulence),
        } }];
        const vortex = record(effect?.vortex);
        if (vortex) return [{ vortex: {
          ...normalizeEffect(vortex),
          swirl: number(vortex.swirl),
          speed: number(vortex.speed),
          eyeSize: number(vortex.eyeSize),
          clockwise: boolean(vortex.clockwise),
          turbulence: number(vortex.turbulence),
        } }];
        const creepingVines = record(effect?.creepingVines);
        if (creepingVines) return [{ creepingVines: {
          ...normalizeEffect(creepingVines),
          growth: number(creepingVines.growth),
          speed: number(creepingVines.speed),
          scale: number(creepingVines.scale),
          turbulence: number(creepingVines.turbulence),
        } }];
        const underwaterCaustics = record(effect?.underwaterCaustics);
        if (underwaterCaustics) return [{ underwaterCaustics: {
          ...normalizeEffect(underwaterCaustics),
          intensity: number(underwaterCaustics.intensity),
          speed: number(underwaterCaustics.speed),
          scale: number(underwaterCaustics.scale),
          turbulence: number(underwaterCaustics.turbulence),
        } }];
        const heatShimmer = record(effect?.heatShimmer);
        if (heatShimmer) return [{ heatShimmer: {
          ...normalizeEffect(heatShimmer),
          intensity: number(heatShimmer.intensity),
          speed: number(heatShimmer.speed),
          scale: number(heatShimmer.scale),
          turbulence: number(heatShimmer.turbulence),
        } }];
        const rgbShift = record(effect?.rgbShift);
        if (rgbShift) return [{ rgbShift: {
          ...normalizeEffect(rgbShift),
          intensity: number(rgbShift.intensity),
          speed: number(rgbShift.speed),
          scale: number(rgbShift.scale),
          turbulence: number(rgbShift.turbulence),
        } }];
        const arcLightning = record(effect?.arcLightning);
        if (arcLightning) return [{ arcLightning: {
          ...normalizeEffect(arcLightning),
          intensity: number(arcLightning.intensity),
          speed: number(arcLightning.speed),
          scale: number(arcLightning.scale),
          turbulence: number(arcLightning.turbulence),
          width: number(arcLightning.width) || 1.6,
        } }];
        const spiderWebs = record(effect?.spiderWebs);
        if (spiderWebs) return [{ spiderWebs: {
          ...normalizeEffect(spiderWebs),
          coverage: number(spiderWebs.coverage),
          speed: number(spiderWebs.speed),
          scale: number(spiderWebs.scale),
          turbulence: number(spiderWebs.turbulence),
        } }];
        const portal = record(effect?.portal);
        if (portal) return [{ portal: {
          ...normalizeEffectBase(portal),
          position: vector(record(portal.position) ?? {}),
          radius: number(portal.radius),
          swirl: number(portal.swirl),
          rim: number(portal.rim),
          speed: number(portal.speed),
          turbulence: number(portal.turbulence),
        } }];
        const wallOfFire = record(effect?.wallOfFire);
        if (wallOfFire) return [{ wallOfFire: {
          ...normalizeEffect(wallOfFire),
          width: number(wallOfFire.width),
          intensity: number(wallOfFire.intensity),
          speed: number(wallOfFire.speed),
          turbulence: number(wallOfFire.turbulence),
        } }];
        return [];
      }),
    } } : {}),
  };
}

function normalizeEffectBase(value: Record<string, unknown>) {
  const color = record(value.color);
  return {
    id: string(value.id),
    name: string(value.name),
    visible: boolean(value.visible),
    seed: number(value.seed),
    ...(color ? { color: { r: number(color.r), g: number(color.g), b: number(color.b) } } : {}),
    opacity: number(value.opacity),
  };
}

function normalizeEffect(value: Record<string, unknown>) {
  return {
    ...normalizeEffectBase(value),
    vertices: array(value.vertices).map((point) => vector(record(point) ?? {})),
  };
}

function polygons(value: unknown) {
  return array(value).map((item) => {
    const polygon = record(item) ?? {};
    const id = string(polygon.id);
    const name = string(polygon.name);
    return {
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
      type: number(polygon.type),
      verticies: array(polygon.verticies).map((point) => vector(record(point) ?? {})),
      visibleOnTable: boolean(polygon.visibleOnTable),
      ...(has(polygon, "obstructionKind") ? { obstructionKind: number(polygon.obstructionKind) } : {}),
      ...(has(polygon, "open") ? { open: boolean(polygon.open) } : {}),
    };
  });
}

const vector = (value: Record<string, unknown>) => ({ x: number(value.x), y: number(value.y) });
const size = (value: Record<string, unknown>) => ({ width: number(value.width), height: number(value.height) });
const transform = (value: Record<string, unknown>) => ({ ...vector(value), rotation: number(value.rotation), width: number(value.width), height: number(value.height) });
const calibration = (value: Record<string, unknown>) => ({ xOffset: number(value.xOffset), yOffset: number(value.yOffset), ppiX: number(value.ppiX), ppiY: number(value.ppiY) });
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
const has = (value: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const string = (value: unknown) => typeof value === "string" ? value : "";
const number = (value: unknown) => typeof value === "number" ? value : 0;
const boolean = (value: unknown) => value === true;
