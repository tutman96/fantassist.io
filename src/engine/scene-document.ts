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

export interface FogPolygon {
  readonly id?: string;
  readonly name?: string;
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly visibleOnTable: boolean;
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

export type SceneEffect = RainEffect | EmbersEffect | FirefliesEffect | CloudEffect | AcidPoolEffect | LavaPoolEffect | IceFieldEffect | CreepingVinesEffect | UnderwaterCausticsEffect | VortexEffect | PortalEffect | WallOfFireEffect;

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

export type SceneLayer = AssetSceneLayer | FogSceneLayer | EffectsSceneLayer;

export interface SceneDocument {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly table: TableCamera;
  readonly environment: SceneEnvironment;
  readonly layers: readonly SceneLayer[];
  readonly assets: readonly ImageAsset[];
}

type SceneDocumentInput = Omit<SceneDocument, "table" | "environment"> & {
  readonly table?: TableCamera;
  readonly environment?: SceneEnvironmentInput;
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
