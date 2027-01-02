import type { CloudEffect, SceneEffect } from "@/engine/scene-document";
import type { EffectTool } from "@/features/editor/editor-tool";

export interface EditorEffectSliderControl {
  readonly kind: "slider";
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  read(effect: SceneEffect): number;
  write(effect: SceneEffect, value: number): SceneEffect;
  display(value: number): string;
}

export interface EditorEffectRangeControl {
  readonly kind: "range";
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly minGap: number;
  read(effect: SceneEffect): readonly [number, number];
  write(effect: SceneEffect, value: readonly [number, number]): SceneEffect;
  display(value: readonly [number, number]): string;
}

export interface EditorEffectToggleControl {
  readonly kind: "toggle";
  readonly label: string;
  readonly onLabel: string;
  readonly offLabel: string;
  read(effect: SceneEffect): boolean;
  write(effect: SceneEffect, value: boolean): SceneEffect;
}

export type EditorEffectControl = EditorEffectSliderControl | EditorEffectRangeControl | EditorEffectToggleControl;

export interface EditorEffectDefinition {
  readonly kind: EffectTool;
  readonly label: string;
  readonly iconClassName: string;
  readonly geometry: "polygon" | "open-path" | "point";
  readonly geometryNoun: "area" | "path" | "circle";
  readonly controls: readonly EditorEffectControl[];
  create(id: string, seed: number): SceneEffect;
}

export const EDITOR_EFFECT_DEFINITIONS: Readonly<Record<EffectTool, EditorEffectDefinition>> = Object.freeze({
  rain: {
    kind: "rain",
    label: "Rain",
    iconClassName: "size-3 text-cyan-100/70",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Emission density", 0.1, 8, 0.1, 1, " / grid² / s", (effect) => effect.kind === "rain" ? effect.density : 0, (effect, density) => effect.kind === "rain" ? { ...effect, density } : effect),
      effectControl("Fall speed", 0.5, 24, 0.5, 1, "", (effect) => effect.kind === "rain" ? effect.speed : 0, (effect, speed) => effect.kind === "rain" ? { ...effect, speed } : effect),
      effectControl("Drop size", 0.05, 2, 0.05, 2, " grid", (effect) => effect.kind === "rain" ? effect.dropSize : 0, (effect, dropSize) => effect.kind === "rain" ? { ...effect, dropSize } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "rain", name: "Rain", visible: true, vertices: [],
      color: { r: 166, g: 211, b: 255 }, opacity: 0.2, density: 3.5, speed: 9, dropSize: 0.3,
    }),
  },
  embers: {
    kind: "embers",
    label: "Embers",
    iconClassName: "size-3 text-orange-300/80",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Emission density", 0.1, 6, 0.1, 1, " / grid² / s", (effect) => effect.kind === "embers" ? effect.density : 0, (effect, density) => effect.kind === "embers" ? { ...effect, density } : effect),
      effectControl("Lift speed", 0.25, 4, 0.05, 2, "", (effect) => effect.kind === "embers" ? effect.speed : 0, (effect, speed) => effect.kind === "embers" ? { ...effect, speed } : effect),
      effectControl("Spark size", 0.03, 0.5, 0.01, 2, " grid", (effect) => effect.kind === "embers" ? effect.particleSize : 0, (effect, particleSize) => effect.kind === "embers" ? { ...effect, particleSize } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "embers", name: "Embers", visible: true, vertices: [],
      color: { r: 255, g: 113, b: 42 }, opacity: 0.78, density: 1.6, speed: 1.2, particleSize: 0.12,
    }),
  },
  fireflies: {
    kind: "fireflies",
    label: "Fireflies",
    iconClassName: "size-3 text-lime-200/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Emission density", 0.1, 6, 0.1, 1, " / grid² / s", (effect) => effect.kind === "fireflies" ? effect.density : 0, (effect, density) => effect.kind === "fireflies" ? { ...effect, density } : effect),
      effectControl("Wander speed", 0.25, 4, 0.05, 2, "", (effect) => effect.kind === "fireflies" ? effect.speed : 0, (effect, speed) => effect.kind === "fireflies" ? { ...effect, speed } : effect),
      effectControl("Glow size", 0.03, 0.5, 0.01, 2, " grid", (effect) => effect.kind === "fireflies" ? effect.particleSize : 0, (effect, particleSize) => effect.kind === "fireflies" ? { ...effect, particleSize } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "fireflies", name: "Fireflies", visible: true, vertices: [],
      color: { r: 224, g: 255, b: 122 }, opacity: 0.9, density: 0.35, speed: 0.9, particleSize: 0.09,
    }),
  },
  cloud: {
    kind: "cloud",
    label: "Cloud",
    iconClassName: "size-3 text-slate-200/75",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Coverage", 0, 100, 1, 0, "%", (effect) => effect.kind === "cloud" ? effect.coverage * 100 : 0, (effect, coverage) => effect.kind === "cloud" ? { ...effect, coverage: coverage / 100 } : effect),
      effectControl("Drift speed", 0.02, 2.5, 0.02, 2, " grid / s", (effect) => effect.kind === "cloud" ? effect.speed : 0, (effect, speed) => effect.kind === "cloud" ? { ...effect, speed } : effect),
      effectControl("Cloud scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "cloud" ? effect.scale : 0, (effect, scale) => effect.kind === "cloud" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "cloud" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "cloud" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "cloud", name: "Cloud", visible: true, vertices: [],
      color: { r: 96, g: 101, b: 110 }, opacity: 0.64, coverage: 0.58, speed: 0.18, scale: 3, turbulence: 0.65,
    }),
  },
  "acid-pool": {
    kind: "acid-pool",
    label: "Acid Pool",
    iconClassName: "size-3 text-lime-300/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Bubbles", 0, 100, 1, 0, "%", (effect) => effect.kind === "acid-pool" ? effect.bubbles * 100 : 0, (effect, bubbles) => effect.kind === "acid-pool" ? { ...effect, bubbles: bubbles / 100 } : effect),
      effectControl("Flow speed", 0.02, 2.5, 0.02, 2, " grid / s", (effect) => effect.kind === "acid-pool" ? effect.speed : 0, (effect, speed) => effect.kind === "acid-pool" ? { ...effect, speed } : effect),
      effectControl("Pool scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "acid-pool" ? effect.scale : 0, (effect, scale) => effect.kind === "acid-pool" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "acid-pool" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "acid-pool" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "acid-pool", name: "Acid Pool", visible: true, vertices: [],
      color: { r: 118, g: 222, b: 74 }, opacity: 0.86, bubbles: 0.6, speed: 0.34, scale: 2.4, turbulence: 0.72,
    }),
  },
  "lava-pool": {
    kind: "lava-pool",
    label: "Lava Pool",
    iconClassName: "size-3 text-orange-300/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Crust", 0, 100, 1, 0, "%", (effect) => effect.kind === "lava-pool" ? effect.crust * 100 : 0, (effect, crust) => effect.kind === "lava-pool" ? { ...effect, crust: crust / 100 } : effect),
      effectRangeControl("Temperature range", 400, 10000, 50, 50, " K",
        (effect) => effect.kind === "lava-pool" ? [effect.minTemperature, effect.maxTemperature] : [400, 6000],
        (effect, [minTemperature, maxTemperature]) => effect.kind === "lava-pool" ? { ...effect, minTemperature, maxTemperature } : effect),
      effectControl("Flow speed", 0.02, 2.5, 0.02, 2, " grid / s", (effect) => effect.kind === "lava-pool" ? effect.speed : 0, (effect, speed) => effect.kind === "lava-pool" ? { ...effect, speed } : effect),
      effectControl("Pool scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "lava-pool" ? effect.scale : 0, (effect, scale) => effect.kind === "lava-pool" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "lava-pool" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "lava-pool" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "lava-pool", name: "Lava Pool", visible: true, vertices: [],
      color: { r: 255, g: 94, b: 24 }, opacity: 0.95, crust: 0.58, speed: 0.22, scale: 2.6, turbulence: 0.65,
      minTemperature: 400, maxTemperature: 6000,
    }),
  },
  "ice-field": {
    kind: "ice-field",
    label: "Ice Field",
    iconClassName: "size-3 text-sky-200/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Frost", 0, 100, 1, 0, "%", (effect) => effect.kind === "ice-field" ? effect.frost * 100 : 0, (effect, frost) => effect.kind === "ice-field" ? { ...effect, frost: frost / 100 } : effect),
      effectControl("Shimmer speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "ice-field" ? effect.speed : 0, (effect, speed) => effect.kind === "ice-field" ? { ...effect, speed } : effect),
      effectControl("Field scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "ice-field" ? effect.scale : 0, (effect, scale) => effect.kind === "ice-field" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "ice-field" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "ice-field" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "ice-field", name: "Ice Field", visible: true, vertices: [],
      color: { r: 146, g: 218, b: 255 }, opacity: 0.88, frost: 0.55, speed: 0.24, scale: 2.8, turbulence: 0.58,
    }),
  },
  vortex: {
    kind: "vortex",
    label: "Vortex",
    iconClassName: "size-3 text-sky-300/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Swirl", 0, 100, 1, 0, "%", (effect) => effect.kind === "vortex" ? effect.swirl * 100 : 0, (effect, swirl) => effect.kind === "vortex" ? { ...effect, swirl: swirl / 100 } : effect),
      effectControl("Eye size", 0, 70, 1, 0, "%", (effect) => effect.kind === "vortex" ? effect.eyeSize * 100 : 0, (effect, eyeSize) => effect.kind === "vortex" ? { ...effect, eyeSize: eyeSize / 100 } : effect),
      effectToggleControl("Spin direction", "Clockwise", "Counterclockwise",
        (effect) => effect.kind === "vortex" ? effect.clockwise : true,
        (effect, clockwise) => effect.kind === "vortex" ? { ...effect, clockwise } : effect),
      effectControl("Spin speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "vortex" ? effect.speed : 0, (effect, speed) => effect.kind === "vortex" ? { ...effect, speed } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "vortex" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "vortex" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "vortex", name: "Vortex", visible: true, vertices: [],
      color: { r: 111, g: 190, b: 255 }, opacity: 0.9, swirl: 0.65, eyeSize: 0.16, clockwise: true, speed: 0.34, turbulence: 0.64,
    }),
  },
  "creeping-vines": {
    kind: "creeping-vines",
    label: "Creeping Vines",
    iconClassName: "size-3 text-green-300/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Growth", 0, 100, 1, 0, "%", (effect) => effect.kind === "creeping-vines" ? effect.growth * 100 : 0, (effect, growth) => effect.kind === "creeping-vines" ? { ...effect, growth: growth / 100 } : effect),
      effectControl("Sway speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "creeping-vines" ? effect.speed : 0, (effect, speed) => effect.kind === "creeping-vines" ? { ...effect, speed } : effect),
      effectControl("Vine scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "creeping-vines" ? effect.scale : 0, (effect, scale) => effect.kind === "creeping-vines" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "creeping-vines" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "creeping-vines" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "creeping-vines", name: "Creeping Vines", visible: true, vertices: [],
      color: { r: 84, g: 168, b: 76 }, opacity: 0.94, growth: 0.65, speed: 0.28, scale: 2.4, turbulence: 0.68,
    }),
  },
  "underwater-caustics": {
    kind: "underwater-caustics",
    label: "Underwater Caustics",
    iconClassName: "size-3 text-cyan-200/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Caustic intensity", 0, 100, 1, 0, "%", (effect) => effect.kind === "underwater-caustics" ? effect.intensity * 100 : 0, (effect, intensity) => effect.kind === "underwater-caustics" ? { ...effect, intensity: intensity / 100 } : effect),
      effectControl("Ripple speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "underwater-caustics" ? effect.speed : 0, (effect, speed) => effect.kind === "underwater-caustics" ? { ...effect, speed } : effect),
      effectControl("Caustic scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "underwater-caustics" ? effect.scale : 0, (effect, scale) => effect.kind === "underwater-caustics" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "underwater-caustics" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "underwater-caustics" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "underwater-caustics", name: "Underwater Caustics", visible: true, vertices: [],
      color: { r: 118, g: 214, b: 255 }, opacity: 0.82, intensity: 0.72, speed: 0.32, scale: 3.2, turbulence: 0.62,
    }),
  },
  "heat-shimmer": {
    kind: "heat-shimmer",
    label: "Heat Shimmer",
    iconClassName: "size-3 text-amber-200/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Distortion strength", 0, 100, 1, 0, "%", (effect) => effect.kind === "heat-shimmer" ? effect.intensity * 100 : 0, (effect, intensity) => effect.kind === "heat-shimmer" ? { ...effect, intensity: intensity / 100 } : effect),
      effectControl("Shimmer speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "heat-shimmer" ? effect.speed : 0, (effect, speed) => effect.kind === "heat-shimmer" ? { ...effect, speed } : effect),
      effectControl("Wave scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "heat-shimmer" ? effect.scale : 0, (effect, scale) => effect.kind === "heat-shimmer" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "heat-shimmer" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "heat-shimmer" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "heat-shimmer", name: "Heat Shimmer", visible: true, vertices: [],
      color: { r: 255, g: 232, b: 196 }, opacity: 0.82, intensity: 0.62, speed: 0.42, scale: 2.4, turbulence: 0.68,
    }),
  },
  "rgb-shift": {
    kind: "rgb-shift",
    label: "RGB Shift",
    iconClassName: "size-3 text-fuchsia-200/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Channel separation", 0, 100, 1, 0, "%", (effect) => effect.kind === "rgb-shift" ? effect.intensity * 100 : 0, (effect, intensity) => effect.kind === "rgb-shift" ? { ...effect, intensity: intensity / 100 } : effect),
      effectControl("Glitch rate", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "rgb-shift" ? effect.speed : 0, (effect, speed) => effect.kind === "rgb-shift" ? { ...effect, speed } : effect),
      effectControl("Band scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "rgb-shift" ? effect.scale : 0, (effect, scale) => effect.kind === "rgb-shift" ? { ...effect, scale } : effect),
      effectControl("Chaos", 0, 100, 1, 0, "%", (effect) => effect.kind === "rgb-shift" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "rgb-shift" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "rgb-shift", name: "RGB Shift", visible: true, vertices: [],
      color: { r: 255, g: 255, b: 255 }, opacity: 0.9, intensity: 0.74, speed: 0.54, scale: 2.2, turbulence: 0.74,
    }),
  },
  "arc-lightning": {
    kind: "arc-lightning",
    label: "Arc Lightning",
    iconClassName: "size-3 text-sky-200/90",
    geometry: "open-path",
    geometryNoun: "path",
    controls: [
      effectControl("Width", 0.1, 6, 0.1, 1, " grid", (effect) => effect.kind === "arc-lightning" ? effect.width : 0, (effect, width) => effect.kind === "arc-lightning" ? { ...effect, width } : effect),
      effectControl("Arc intensity", 0, 100, 1, 0, "%", (effect) => effect.kind === "arc-lightning" ? effect.intensity * 100 : 0, (effect, intensity) => effect.kind === "arc-lightning" ? { ...effect, intensity: intensity / 100 } : effect),
      effectControl("Restrike rate", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "arc-lightning" ? effect.speed : 0, (effect, speed) => effect.kind === "arc-lightning" ? { ...effect, speed } : effect),
      effectControl("Arc scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "arc-lightning" ? effect.scale : 0, (effect, scale) => effect.kind === "arc-lightning" ? { ...effect, scale } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "arc-lightning" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "arc-lightning" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "arc-lightning", name: "Arc Lightning", visible: true, vertices: [],
      color: { r: 160, g: 220, b: 255 }, opacity: 0.95, width: 1.6, intensity: 0.88, speed: 0.85, scale: 3.2, turbulence: 0.68,
    }),
  },
  "spider-webs": {
    kind: "spider-webs",
    label: "Spider Webs",
    iconClassName: "size-3 text-slate-100/85",
    geometry: "polygon",
    geometryNoun: "area",
    controls: [
      effectControl("Density", 0, 100, 1, 0, "%", (effect) => effect.kind === "spider-webs" ? effect.coverage * 100 : 0, (effect, coverage) => effect.kind === "spider-webs" ? { ...effect, coverage: coverage / 100 } : effect),
      effectControl("Sway speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "spider-webs" ? effect.speed : 0, (effect, speed) => effect.kind === "spider-webs" ? { ...effect, speed } : effect),
      effectControl("Web scale", 0.25, 12, 0.25, 2, " grid", (effect) => effect.kind === "spider-webs" ? effect.scale : 0, (effect, scale) => effect.kind === "spider-webs" ? { ...effect, scale } : effect),
      effectControl("Irregularity", 0, 100, 1, 0, "%", (effect) => effect.kind === "spider-webs" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "spider-webs" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "spider-webs", name: "Spider Webs", visible: true, vertices: [],
      color: { r: 214, g: 230, b: 246 }, opacity: 0.84, coverage: 0.72, speed: 0.22, scale: 2.6, turbulence: 0.42,
    }),
  },
  portal: {
    kind: "portal",
    label: "Portal",
    iconClassName: "size-3 text-violet-300/85",
    geometry: "point",
    geometryNoun: "circle",
    controls: [
      effectControl("Radius", 0.5, 20, 0.25, 2, " grid", (effect) => effect.kind === "portal" ? effect.radius : 0, (effect, radius) => effect.kind === "portal" ? { ...effect, radius } : effect),
      effectControl("Swirl", 0, 100, 1, 0, "%", (effect) => effect.kind === "portal" ? effect.swirl * 100 : 0, (effect, swirl) => effect.kind === "portal" ? { ...effect, swirl: swirl / 100 } : effect),
      effectControl("Rim", 0, 100, 1, 0, "%", (effect) => effect.kind === "portal" ? effect.rim * 100 : 0, (effect, rim) => effect.kind === "portal" ? { ...effect, rim: rim / 100 } : effect),
      effectControl("Spin speed", 0.02, 2.5, 0.02, 2, "", (effect) => effect.kind === "portal" ? effect.speed : 0, (effect, speed) => effect.kind === "portal" ? { ...effect, speed } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "portal" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "portal" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "portal", name: "Portal", visible: true, position: { x: 0, y: 0 }, radius: 2.5,
      color: { r: 112, g: 62, b: 255 }, opacity: 0.92, swirl: 0.7, rim: 0.55, speed: 0.35, turbulence: 0.6,
    }),
  },
  "wall-of-fire": {
    kind: "wall-of-fire",
    label: "Wall of Fire",
    iconClassName: "size-3 text-amber-300/85",
    geometry: "open-path",
    geometryNoun: "path",
    controls: [
      effectControl("Width", 0.1, 6, 0.1, 1, " grid", (effect) => effect.kind === "wall-of-fire" ? effect.width : 0, (effect, width) => effect.kind === "wall-of-fire" ? { ...effect, width } : effect),
      effectControl("Intensity", 0, 100, 1, 0, "%", (effect) => effect.kind === "wall-of-fire" ? effect.intensity * 100 : 0, (effect, intensity) => effect.kind === "wall-of-fire" ? { ...effect, intensity: intensity / 100 } : effect),
      effectControl("Flame speed", 0.5, 6, 0.1, 1, "", (effect) => effect.kind === "wall-of-fire" ? effect.speed : 0, (effect, speed) => effect.kind === "wall-of-fire" ? { ...effect, speed } : effect),
      effectControl("Turbulence", 0, 100, 1, 0, "%", (effect) => effect.kind === "wall-of-fire" ? effect.turbulence * 100 : 0, (effect, turbulence) => effect.kind === "wall-of-fire" ? { ...effect, turbulence: turbulence / 100 } : effect),
    ],
    create: (id, seed) => ({
      id, seed, kind: "wall-of-fire", name: "Wall of Fire", visible: true, vertices: [],
      color: { r: 255, g: 91, b: 24 }, opacity: 0.9, width: 1.2, intensity: 0.86, speed: 1.3,
      turbulence: 0.78,
    }),
  },
});

export const CLOUD_PRESETS: readonly { readonly name: string; readonly effect: Pick<CloudEffect, "color" | "opacity" | "coverage" | "speed" | "scale" | "turbulence"> }[] = [
  { name: "Smoke", effect: { color: { r: 96, g: 101, b: 110 }, opacity: 0.64, coverage: 0.58, speed: 0.18, scale: 3, turbulence: 0.65 } },
  { name: "Poison", effect: { color: { r: 91, g: 166, b: 82 }, opacity: 0.58, coverage: 0.55, speed: 0.12, scale: 2.5, turbulence: 0.8 } },
  { name: "Mist", effect: { color: { r: 190, g: 207, b: 218 }, opacity: 0.34, coverage: 0.72, speed: 0.08, scale: 5, turbulence: 0.35 } },
  { name: "Dust", effect: { color: { r: 171, g: 128, b: 84 }, opacity: 0.5, coverage: 0.5, speed: 0.3, scale: 3.5, turbulence: 0.55 } },
];

function effectControl(
  label: string,
  min: number,
  max: number,
  step: number,
  fractionDigits: number,
  suffix: string,
  read: EditorEffectSliderControl["read"],
  write: EditorEffectSliderControl["write"],
): EditorEffectSliderControl {
  return { kind: "slider", label, min, max, step, read, write, display: (value) => `${value.toFixed(fractionDigits)}${suffix}` };
}

function effectToggleControl(
  label: string,
  onLabel: string,
  offLabel: string,
  read: EditorEffectToggleControl["read"],
  write: EditorEffectToggleControl["write"],
): EditorEffectToggleControl {
  return { kind: "toggle", label, onLabel, offLabel, read, write };
}

function effectRangeControl(
  label: string,
  min: number,
  max: number,
  step: number,
  minGap: number,
  suffix: string,
  read: EditorEffectRangeControl["read"],
  write: EditorEffectRangeControl["write"],
): EditorEffectRangeControl {
  return {
    kind: "range",
    label,
    min,
    max,
    step,
    minGap,
    read,
    write,
    display: ([low, high]) => `${low.toFixed(0)}–${high.toFixed(0)}${suffix}`,
  };
}

export function editorEffectDefinition(effect: SceneEffect | EffectTool): EditorEffectDefinition {
  return EDITOR_EFFECT_DEFINITIONS[typeof effect === "string" ? effect : effect.kind];
}

export function createDefaultEffect(effect: EffectTool): SceneEffect {
  return editorEffectDefinition(effect).create(
    crypto.randomUUID(),
    crypto.getRandomValues(new Uint32Array(1))[0],
  );
}
