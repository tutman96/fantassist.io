export interface V1Campaign {
  readonly id: string;
  readonly name: string;
}

export interface V1Vector {
  readonly x: number;
  readonly y: number;
}

export interface V1Size {
  readonly width: number;
  readonly height: number;
}

export interface V1AssetTransform {
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly width: number;
  readonly height: number;
}

export interface V1AssetCalibration {
  readonly xOffset: number;
  readonly yOffset: number;
  readonly ppiX: number;
  readonly ppiY: number;
}

export interface V1Asset {
  readonly id: string;
  readonly type: number;
  readonly size?: V1Size;
  readonly transform?: V1AssetTransform;
  readonly calibration?: V1AssetCalibration;
  readonly snapToGrid?: boolean;
  readonly volume?: number;
}

export interface V1AssetLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly type: number;
  readonly assets: Readonly<Record<string, V1Asset>>;
}

export interface V1Color {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface V1LightSource {
  readonly id?: string;
  readonly name?: string;
  readonly position?: V1Vector;
  readonly brightLightDistance: number;
  readonly dimLightDistance: number;
  readonly color?: V1Color;
}

export interface V1Polygon {
  readonly id?: string;
  readonly name?: string;
  readonly type: number;
  readonly verticies: readonly V1Vector[];
  readonly visibleOnTable: boolean;
  readonly obstructionKind?: number;
  readonly open?: boolean;
}

export interface V1FogLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly type: number;
  readonly lightSources: readonly V1LightSource[];
  readonly obstructionPolygons: readonly V1Polygon[];
  readonly fogPolygons: readonly V1Polygon[];
  readonly fogClearPolygons: readonly V1Polygon[];
}

export interface V1EffectColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface V1EffectBase {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly seed: number;
  readonly color?: V1EffectColor;
  readonly opacity: number;
}

export interface V1PolygonEffectBase extends V1EffectBase {
  readonly vertices: readonly V1Vector[];
}

interface V1ParticleEffectBase extends V1PolygonEffectBase {
  readonly density: number;
  readonly speed: number;
}

export interface V1RainEffect extends V1ParticleEffectBase {
  readonly dropSize: number;
}

export interface V1EmbersEffect extends V1ParticleEffectBase {
  readonly particleSize: number;
}

export interface V1FirefliesEffect extends V1ParticleEffectBase {
  readonly particleSize: number;
}

export interface V1CloudEffect extends V1PolygonEffectBase {
  readonly coverage: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface V1AcidPoolEffect extends V1PolygonEffectBase {
  readonly bubbles: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface V1LavaPoolEffect extends V1PolygonEffectBase {
  readonly crust: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
  readonly minTemperature: number;
  readonly maxTemperature: number;
}

export interface V1IceFieldEffect extends V1PolygonEffectBase {
  readonly frost: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface V1CreepingVinesEffect extends V1PolygonEffectBase {
  readonly growth: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface V1UnderwaterCausticsEffect extends V1PolygonEffectBase {
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}
export interface V1HeatShimmerEffect extends V1PolygonEffectBase {
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}
export interface V1RgbShiftEffect extends V1PolygonEffectBase {
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}
export interface V1ArcLightningEffect extends V1PolygonEffectBase {
  readonly intensity: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
  readonly width: number;
}
export interface V1SpiderWebsEffect extends V1PolygonEffectBase {
  readonly coverage: number;
  readonly speed: number;
  readonly scale: number;
  readonly turbulence: number;
}

export interface V1VortexEffect extends V1PolygonEffectBase {
  readonly swirl: number;
  readonly eyeSize: number;
  readonly clockwise: boolean;
  readonly speed: number;
  readonly turbulence: number;
}

export interface V1WallOfFireEffect extends V1PolygonEffectBase {
  readonly width: number;
  readonly intensity: number;
  readonly speed: number;
  readonly turbulence: number;
}

export interface V1PortalEffect extends V1EffectBase {
  readonly position: V1Vector;
  readonly radius: number;
  readonly swirl: number;
  readonly rim: number;
  readonly speed: number;
  readonly turbulence: number;
}

export interface V1Effect {
  readonly rain?: V1RainEffect;
  readonly embers?: V1EmbersEffect;
  readonly fireflies?: V1FirefliesEffect;
  readonly cloud?: V1CloudEffect;
  readonly acidPool?: V1AcidPoolEffect;
  readonly lavaPool?: V1LavaPoolEffect;
  readonly iceField?: V1IceFieldEffect;
  readonly creepingVines?: V1CreepingVinesEffect;
  readonly underwaterCaustics?: V1UnderwaterCausticsEffect;
  readonly heatShimmer?: V1HeatShimmerEffect;
  readonly rgbShift?: V1RgbShiftEffect;
  readonly arcLightning?: V1ArcLightningEffect;
  readonly spiderWebs?: V1SpiderWebsEffect;
  readonly vortex?: V1VortexEffect;
  readonly portal?: V1PortalEffect;
  readonly wallOfFire?: V1WallOfFireEffect;
}

export interface V1EffectsLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly type: number;
  readonly effects: readonly V1Effect[];
}

export interface V1Layer {
  readonly assetLayer?: V1AssetLayer;
  readonly fogLayer?: V1FogLayer;
  readonly effectsLayer?: V1EffectsLayer;
  readonly markerLayer?: V1MarkerLayer;
}

export interface V1TableOptions {
  readonly displayGrid: boolean;
  readonly offset?: V1Vector;
  readonly rotation: number;
  readonly scale: number;
}

export interface V1RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface V1GridAppearance {
  readonly color?: V1RgbColor;
  readonly opacity?: number;
}

export interface V1AmbientLight {
  readonly color?: V1RgbColor;
  readonly intensity?: number;
}

export interface V1SceneEnvironment {
  readonly grid?: V1GridAppearance;
  readonly ambient?: V1AmbientLight;
}

export interface V1ExploredMask {
  readonly originX: number;
  readonly originY: number;
  readonly columns: number;
  readonly rows: number;
  readonly cellsPerGrid?: number;
  readonly cells: Uint8Array;
}

export interface V1LivePlayState {
  readonly active: boolean;
  readonly visionRadius?: number;
  readonly explored?: V1ExploredMask;
}

export interface V1MarkerColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface V1Marker {
  readonly id?: string;
  readonly name?: string;
  readonly position?: V1Vector;
  readonly color?: V1MarkerColor;
  readonly visionEnabled?: boolean;
}

export interface V1MarkerLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly type: number;
  readonly markers: readonly V1Marker[];
}

export interface V1Scene {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly table?: V1TableOptions;
  readonly environment?: V1SceneEnvironment;
  readonly livePlay?: V1LivePlayState;
  readonly layers: readonly V1Layer[];
}

export interface V1SceneExportFile {
  readonly id: string;
  readonly payload: Uint8Array;
  readonly mediaType: string;
}

export interface V1SceneExport {
  readonly scene: V1Scene;
  readonly files: readonly V1SceneExportFile[];
}

export interface V1SceneRecord {
  readonly key: string;
  readonly campaignId: string;
  readonly scene: V1Scene;
}

export class SceneConflictError extends Error {
  constructor(
    readonly expectedVersion: number,
    readonly actualVersion: number
  ) {
    super(`Scene changed externally (expected version ${expectedVersion}, found ${actualVersion})`);
    this.name = "SceneConflictError";
  }
}
