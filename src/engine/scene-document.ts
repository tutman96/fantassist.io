import { DEFAULT_TABLE_CAMERA } from "./table-camera";
import type { TableCamera } from "./table-camera";

export interface AssetTransform {
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly width: number;
  readonly height: number;
}

export interface AssetCalibration {
  readonly xOffset: number;
  readonly yOffset: number;
  readonly ppiX: number;
  readonly ppiY: number;
}

export type AssetMediaType = "image" | "video";

export interface SceneAsset {
  readonly id: string;
  readonly layerId: string;
  readonly mediaId: string;
  readonly name: string;
  readonly type: AssetMediaType;
  readonly visible: boolean;
  readonly intrinsicSize: { readonly width: number; readonly height: number };
  readonly calibration?: AssetCalibration;
  readonly transform: AssetTransform;
  readonly volume?: number;
}

export type ImageAsset = SceneAsset;

export const OBSTRUCTION_KINDS = ["wall", "door", "window", "portcullis"] as const;
export type ObstructionKind = (typeof OBSTRUCTION_KINDS)[number];

export function isOpenableObstruction(kind: ObstructionKind): boolean {
  return kind === "door" || kind === "portcullis";
}

export function obstructionBlocksLight(kind: ObstructionKind, open: boolean): boolean {
  if (kind === "window") return false;
  return !(isOpenableObstruction(kind) && open);
}

export interface FogPolygon {
  readonly id?: string;
  readonly name?: string;
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly visibleOnTable: boolean;
  readonly kind?: ObstructionKind;
  readonly open?: boolean;
}

export interface SceneLight {
  readonly id?: string;
  readonly name?: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly brightLightDistance: number;
  readonly dimLightDistance: number;
  readonly color: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
}

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface SceneGridAppearance {
  readonly color: RgbColor | null;
  readonly opacity: number;
}

export interface SceneAmbientLight {
  readonly color: RgbColor;
  readonly intensity: number;
}

export interface SceneEnvironment {
  readonly grid: SceneGridAppearance;
  readonly ambient: SceneAmbientLight;
}

export interface SceneEnvironmentInput {
  readonly grid?: {
    readonly color?: RgbColor | null;
    readonly opacity?: number;
  };
  readonly ambient?: {
    readonly color?: RgbColor;
    readonly intensity?: number;
  };
}

export const EXPLORED_CELLS_PER_GRID = 4;
export const LEGACY_EXPLORED_CELLS_PER_GRID = 2;
export const MAX_EXPLORED_CELLS_PER_GRID = 64;
export const DEFAULT_VISION_RADIUS = 12;
export const MAX_VISION_RADIUS = 100;
export const MAX_EXPLORED_MASK_CELLS = 4_000_000;

export interface ExploredMask {
  readonly originX: number;
  readonly originY: number;
  readonly columns: number;
  readonly rows: number;
  readonly cellsPerGrid: number;
  readonly cells: Uint8Array;
}

export interface LivePlayState {
  readonly active: boolean;
  readonly visionRadius: number;
  readonly explored?: ExploredMask;
}

export interface LivePlayStateInput {
  readonly active?: boolean;
  readonly visionRadius?: number;
  readonly explored?: {
    readonly originX?: number;
    readonly originY?: number;
    readonly columns?: number;
    readonly rows?: number;
    readonly cellsPerGrid?: number;
    readonly cells?: Uint8Array;
  } | null;
}

export const DEFAULT_LIVE_PLAY_STATE: LivePlayState = Object.freeze({
  active: false,
  visionRadius: DEFAULT_VISION_RADIUS,
});

export const MARKER_COLORS: readonly RgbColor[] = Object.freeze([
  Object.freeze({ r: 96, g: 165, b: 250 }),
  Object.freeze({ r: 52, g: 211, b: 153 }),
  Object.freeze({ r: 251, g: 191, b: 36 }),
  Object.freeze({ r: 251, g: 113, b: 133 }),
  Object.freeze({ r: 192, g: 132, b: 252 }),
  Object.freeze({ r: 34, g: 211, b: 238 }),
  Object.freeze({ r: 251, g: 146, b: 60 }),
  Object.freeze({ r: 244, g: 114, b: 182 }),
  Object.freeze({ r: 163, g: 230, b: 53 }),
  Object.freeze({ r: 129, g: 140, b: 248 }),
]);

export function markerPaletteColor(index: number): RgbColor {
  const color = MARKER_COLORS[((index % MARKER_COLORS.length) + MARKER_COLORS.length) % MARKER_COLORS.length];
  return { r: color.r, g: color.g, b: color.b };
}

export interface SceneMarker {
  readonly id: string;
  readonly name: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly color: RgbColor;
  readonly visionEnabled: boolean;
}

export function normalizeLivePlayState(value?: LivePlayStateInput | null): LivePlayState {
  const explored = normalizeExploredMask(value?.explored);
  return {
    active: value?.active === true,
    visionRadius: normalizedRadius(value?.visionRadius),
    ...(explored ? { explored } : {}),
  };
}

export function freezeLivePlayState(state: LivePlayState): LivePlayState {
  const normalized = normalizeLivePlayState(state);
  const explored = normalized.explored;
  return Object.freeze({
    active: normalized.active,
    visionRadius: normalized.visionRadius,
    ...(explored
      ? {
          explored: Object.freeze({
            originX: explored.originX,
            originY: explored.originY,
            columns: explored.columns,
            rows: explored.rows,
            cellsPerGrid: explored.cellsPerGrid,
            cells: Uint8Array.from(explored.cells),
          }),
        }
      : {}),
  });
}

function normalizeExploredMask(value: LivePlayStateInput["explored"]): ExploredMask | undefined {
  if (!value || !(value.cells instanceof Uint8Array)) return undefined;
  const originX = value.originX;
  const originY = value.originY;
  const columns = value.columns;
  const rows = value.rows;
  const cellsPerGrid = value.cellsPerGrid ?? LEGACY_EXPLORED_CELLS_PER_GRID;
  if (
    typeof originX !== "number" || !Number.isInteger(originX) ||
    typeof originY !== "number" || !Number.isInteger(originY) ||
    typeof columns !== "number" || !Number.isInteger(columns) || columns <= 0 ||
    typeof rows !== "number" || !Number.isInteger(rows) || rows <= 0 ||
    !Number.isInteger(cellsPerGrid) || cellsPerGrid <= 0 || cellsPerGrid > MAX_EXPLORED_CELLS_PER_GRID ||
    columns * rows > MAX_EXPLORED_MASK_CELLS ||
    columns * rows !== value.cells.length
  ) return undefined;
  const mask: ExploredMask = { originX, originY, columns, rows, cellsPerGrid, cells: Uint8Array.from(value.cells) };
  if (cellsPerGrid === EXPLORED_CELLS_PER_GRID) return mask;
  const upsampled = upsampleExploredMask(mask, EXPLORED_CELLS_PER_GRID);
  return upsampled.columns * upsampled.rows <= MAX_EXPLORED_MASK_CELLS ? upsampled : undefined;
}

export function upsampleExploredMask(mask: ExploredMask, cellsPerGrid: number): ExploredMask {
  const sourceCellsPerGrid = mask.cellsPerGrid;
  if (sourceCellsPerGrid === cellsPerGrid) return mask;
  const columns = Math.max(1, Math.ceil(mask.columns * cellsPerGrid / sourceCellsPerGrid));
  const rows = Math.max(1, Math.ceil(mask.rows * cellsPerGrid / sourceCellsPerGrid));
  const cells = new Uint8Array(columns * rows);
  const sample = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= mask.columns || y >= mask.rows) return 0;
    return mask.cells[y * mask.columns + x];
  };
  for (let row = 0; row < rows; row += 1) {
    const gridY = mask.originY + (row + 0.5) / cellsPerGrid;
    const sourceY = (gridY - mask.originY) * sourceCellsPerGrid - 0.5;
    const y0 = Math.floor(sourceY);
    const fy = sourceY - y0;
    for (let column = 0; column < columns; column += 1) {
      const gridX = mask.originX + (column + 0.5) / cellsPerGrid;
      const sourceX = (gridX - mask.originX) * sourceCellsPerGrid - 0.5;
      const x0 = Math.floor(sourceX);
      const fx = sourceX - x0;
      const top = sample(x0, y0) * (1 - fx) + sample(x0 + 1, y0) * fx;
      const bottom = sample(x0, y0 + 1) * (1 - fx) + sample(x0 + 1, y0 + 1) * fx;
      cells[row * columns + column] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return {
    originX: mask.originX,
    originY: mask.originY,
    columns,
    rows,
    cellsPerGrid,
    cells,
  };
}

function normalizedRadius(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_VISION_RADIUS;
  return Math.min(MAX_VISION_RADIUS, value);
}

export const DEFAULT_SCENE_GRID_OPACITY = 0.3;
export const DEFAULT_SCENE_AMBIENT_INTENSITY = 0.06;
export const DEFAULT_SCENE_AMBIENT_COLOR: RgbColor = Object.freeze({ r: 255, g: 255, b: 255 });
export const DEFAULT_SCENE_ENVIRONMENT: SceneEnvironment = Object.freeze({
  grid: Object.freeze({ color: null, opacity: DEFAULT_SCENE_GRID_OPACITY }),
  ambient: Object.freeze({
    color: DEFAULT_SCENE_AMBIENT_COLOR,
    intensity: DEFAULT_SCENE_AMBIENT_INTENSITY,
  }),
});

export function isValidRgbColor(value: unknown): value is RgbColor {
  if (typeof value !== "object" || value === null) return false;
  const color = value as Record<string, unknown>;
  return [color.r, color.g, color.b].every((channel) =>
    typeof channel === "number" && Number.isInteger(channel) && channel >= 0 && channel <= 255
  );
}

export function normalizeSceneEnvironment(value?: SceneEnvironmentInput | null): SceneEnvironment {
  const grid = value?.grid;
  const ambient = value?.ambient;
  const gridColor = grid?.color;
  const ambientColor = ambient?.color;
  return {
    grid: {
      color: isValidRgbColor(gridColor) ? { r: gridColor.r, g: gridColor.g, b: gridColor.b } : null,
      opacity: normalizedUnit(grid?.opacity, DEFAULT_SCENE_GRID_OPACITY),
    },
    ambient: {
      color: isValidRgbColor(ambientColor)
        ? { r: ambientColor.r, g: ambientColor.g, b: ambientColor.b }
        : { ...DEFAULT_SCENE_AMBIENT_COLOR },
      intensity: normalizedUnit(ambient?.intensity, DEFAULT_SCENE_AMBIENT_INTENSITY),
    },
  };
}

export function freezeSceneEnvironment(environment: SceneEnvironment): SceneEnvironment {
  return Object.freeze({
    grid: Object.freeze({
      color: environment.grid.color ? Object.freeze({ ...environment.grid.color }) : null,
      opacity: environment.grid.opacity,
    }),
    ambient: Object.freeze({
      color: Object.freeze({ ...environment.ambient.color }),
      intensity: environment.ambient.intensity,
    }),
  });
}

function normalizedUnit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}

interface SceneEffectBase {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly seed: number;
  readonly color: { readonly r: number; readonly g: number; readonly b: number };
  readonly opacity: number;
}

interface PolygonSceneEffectBase extends SceneEffectBase {
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
}

interface PointSceneEffectBase extends SceneEffectBase {
  readonly position: { readonly x: number; readonly y: number };
  readonly radius: number;
}

export interface RainEffect extends PolygonSceneEffectBase {
  readonly kind: "rain";
  readonly density: number;
  readonly speed: number;
  readonly dropSize: number;
}

export interface EmbersEffect extends PolygonSceneEffectBase {
  readonly kind: "embers";
  readonly density: number;
  readonly speed: number;
  readonly particleSize: number;
}

export interface FirefliesEffect extends PolygonSceneEffectBase {
  readonly kind: "fireflies";
  readonly density: number;
  readonly speed: number;
  readonly particleSize: number;
}

export interface CloudEffect extends PolygonSceneEffectBase {
  readonly kind: "cloud";
  readonly coverage: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface AcidPoolEffect extends PolygonSceneEffectBase {
  readonly kind: "acid-pool";
  readonly bubbles: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface LavaPoolEffect extends PolygonSceneEffectBase {
  readonly kind: "lava-pool";
  readonly crust: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
  readonly minTemperature: number;
  readonly maxTemperature: number;
}

export interface IceFieldEffect extends PolygonSceneEffectBase {
  readonly kind: "ice-field";
  readonly frost: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface VortexEffect extends PolygonSceneEffectBase {
  readonly kind: "vortex";
  readonly swirl: number;
  readonly eyeSize: number;
  readonly clockwise: boolean;
  readonly speed: number;
  readonly turbulence: number;
}

export interface CreepingVinesEffect extends PolygonSceneEffectBase {
  readonly kind: "creeping-vines";
  readonly growth: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface UnderwaterCausticsEffect extends PolygonSceneEffectBase {
  readonly kind: "underwater-caustics";
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface HeatShimmerEffect extends PolygonSceneEffectBase {
  readonly kind: "heat-shimmer";
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface RgbShiftEffect extends PolygonSceneEffectBase {
  readonly kind: "rgb-shift";
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface ArcLightningEffect extends PolygonSceneEffectBase {
  readonly kind: "arc-lightning";
  readonly width: number;
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface SpiderWebsEffect extends PolygonSceneEffectBase {
  readonly kind: "spider-webs";
  readonly coverage: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface PortalEffect extends PointSceneEffectBase {
  readonly kind: "portal";
  readonly swirl: number;
  readonly rim: number;
  readonly speed: number;
  readonly turbulence: number;
}

export interface WallOfFireEffect extends PolygonSceneEffectBase {
  readonly kind: "wall-of-fire";
  readonly width: number;
  readonly intensity: number;
  readonly speed: number;
  readonly turbulence: number;
}

export type SceneEffect = RainEffect | EmbersEffect | FirefliesEffect | CloudEffect | AcidPoolEffect | LavaPoolEffect | IceFieldEffect | CreepingVinesEffect | UnderwaterCausticsEffect | HeatShimmerEffect | RgbShiftEffect | ArcLightningEffect | SpiderWebsEffect | VortexEffect | PortalEffect | WallOfFireEffect;

interface SceneLayerBase {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
}

export interface AssetSceneLayer extends SceneLayerBase {
  readonly type: "assets";
  readonly assetIds: readonly string[];
}

export interface FogSceneLayer extends SceneLayerBase {
  readonly type: "fog";
  readonly assetIds: readonly string[];
  readonly fogPolygons: readonly FogPolygon[];
  readonly fogClearPolygons: readonly FogPolygon[];
  readonly obstructionPolygons: readonly FogPolygon[];
  readonly lightSources: readonly SceneLight[];
}

export interface EffectsSceneLayer extends SceneLayerBase {
  readonly type: "effects";
  readonly effects: readonly SceneEffect[];
}

export interface MarkerSceneLayer extends SceneLayerBase {
  readonly type: "markers";
  readonly markers: readonly SceneMarker[];
}

export type SceneLayer = AssetSceneLayer | FogSceneLayer | EffectsSceneLayer | MarkerSceneLayer;

export interface SceneDocument {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly table: TableCamera;
  readonly environment: SceneEnvironment;
  readonly livePlay: LivePlayState;
  readonly layers: readonly SceneLayer[];
  readonly assets: readonly ImageAsset[];
}

type SceneDocumentInput = Omit<SceneDocument, "table" | "environment" | "livePlay"> & {
  readonly table?: TableCamera;
  readonly environment?: SceneEnvironmentInput;
  readonly livePlay?: LivePlayStateInput;
};

export const SAMPLE_ASSET_ID = "sample/astral-clearing";

export function createSampleSceneDocument(): SceneDocument {
  return freezeSceneDocument({
    id: "sample/scene",
    name: "Astral Clearing",
    version: 0,
    table: DEFAULT_TABLE_CAMERA,
    layers: [
      { id: "sample/assets", name: "Assets", type: "assets", visible: true, assetIds: [SAMPLE_ASSET_ID] },
      {
        id: "sample/fog",
        name: "Fog",
        type: "fog",
        visible: true,
        assetIds: [],
        fogPolygons: [{
          vertices: [{ x: 2, y: 3 }, { x: 18, y: 3 }, { x: 18, y: 19 }, { x: 2, y: 19 }],
          visibleOnTable: true,
        }],
        fogClearPolygons: [{
          vertices: [{ x: 8, y: 8 }, { x: 14, y: 8 }, { x: 14, y: 14 }, { x: 8, y: 14 }],
          visibleOnTable: true,
        }],
        obstructionPolygons: [],
        lightSources: [],
      },
    ],
    assets: [
      {
        id: SAMPLE_ASSET_ID,
        layerId: "sample/assets",
        mediaId: SAMPLE_ASSET_ID,
        name: "Astral clearing map",
        type: "image",
        visible: true,
        intrinsicSize: { width: 1600, height: 800 },
        transform: { x: 1.5, y: 2.5, rotation: 0, width: 36, height: 18 },
      },
    ],
  });
}

export function freezeSceneDocument(scene: SceneDocumentInput): SceneDocument {
  const table = scene.table ?? DEFAULT_TABLE_CAMERA;
  return Object.freeze({
    ...scene,
    table: Object.freeze({
      ...table,
      originGrid: Object.freeze({ ...table.originGrid }),
    }),
    environment: freezeSceneEnvironment(normalizeSceneEnvironment(scene.environment)),
    livePlay: freezeLivePlayState(normalizeLivePlayState(scene.livePlay)),
    layers: Object.freeze(scene.layers.map((layer) => {
      if (layer.type === "assets") {
        return Object.freeze({ ...layer, assetIds: Object.freeze([...layer.assetIds]) });
      }
      if (layer.type === "fog") {
        return Object.freeze({
          ...layer,
          assetIds: Object.freeze([]),
          fogPolygons: freezePolygons(layer.fogPolygons),
          fogClearPolygons: freezePolygons(layer.fogClearPolygons),
          obstructionPolygons: freezePolygons(layer.obstructionPolygons),
          lightSources: Object.freeze(layer.lightSources.map((light) => Object.freeze({
            ...light,
            position: Object.freeze({ ...light.position }),
            color: Object.freeze({ ...light.color }),
          }))),
        });
      }
      if (layer.type === "markers") {
        return Object.freeze({
          ...layer,
          markers: Object.freeze(layer.markers.map((marker) => Object.freeze({
            ...marker,
            position: Object.freeze({ ...marker.position }),
            color: Object.freeze({ ...marker.color }),
          }))),
        });
      }
      return Object.freeze({
        ...layer,
        effects: Object.freeze(layer.effects.map((effect) => Object.freeze({
          ...effect,
          ...("vertices" in effect ? { vertices: Object.freeze(effect.vertices.map((vertex) => Object.freeze({ ...vertex }))) } : {}),
          ...("position" in effect ? { position: Object.freeze({ ...effect.position }) } : {}),
          color: Object.freeze({ ...effect.color }),
        }))),
      });
    })),
    assets: Object.freeze(
      scene.assets.map((asset) =>
        Object.freeze({
          ...asset,
          ...(asset.calibration ? { calibration: Object.freeze({ ...asset.calibration }) } : {}),
          transform: Object.freeze({ ...asset.transform }),
        })
      )
    ),
  });
}

function freezePolygons(polygons: readonly FogPolygon[]): readonly FogPolygon[] {
  return Object.freeze(polygons.map((polygon) => Object.freeze({
    ...polygon,
    vertices: Object.freeze(polygon.vertices.map((vertex) => Object.freeze({ ...vertex }))),
  })));
}
