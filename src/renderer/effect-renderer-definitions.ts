import type { BlendOptions, ShaderSource } from "vgpu";

import type { SceneEffect } from "@/engine/scene-document";
import type { DisplayConfiguration, TableCamera } from "@/engine/table-camera";
import { effectPerspectiveCenter } from "@/renderer/effect-perspective";
import type { SceneShaders } from "@/renderer/vgpu/scene-shaders";

export type ParticleSceneEffect = Extract<SceneEffect, { readonly kind: "rain" | "embers" | "fireflies" }>;
export type CloudSceneEffect = Extract<SceneEffect, { readonly kind: "cloud" }>;
export type AcidPoolSceneEffect = Extract<SceneEffect, { readonly kind: "acid-pool" }>;
export type LavaPoolSceneEffect = Extract<SceneEffect, { readonly kind: "lava-pool" }>;
export type IceFieldSceneEffect = Extract<SceneEffect, { readonly kind: "ice-field" }>;
export type CreepingVinesSceneEffect = Extract<SceneEffect, { readonly kind: "creeping-vines" }>;
export type UnderwaterCausticsSceneEffect = Extract<SceneEffect, { readonly kind: "underwater-caustics" }>;
export type HeatShimmerSceneEffect = Extract<SceneEffect, { readonly kind: "heat-shimmer" }>;
export type RgbShiftSceneEffect = Extract<SceneEffect, { readonly kind: "rgb-shift" }>;
export type ArcLightningSceneEffect = Extract<SceneEffect, { readonly kind: "arc-lightning" }>;
export type SpiderWebsSceneEffect = Extract<SceneEffect, { readonly kind: "spider-webs" }>;
export type VortexSceneEffect = Extract<SceneEffect, { readonly kind: "vortex" }>;
export type PortalSceneEffect = Extract<SceneEffect, { readonly kind: "portal" }>;
export type WallOfFireSceneEffect = Extract<SceneEffect, { readonly kind: "wall-of-fire" }>;

interface EffectRendererDefinitionBase {
  readonly kind: SceneEffect["kind"];
  readonly blend: "additive" | "premultiplied" | BlendOptions;
  readonly guideColor: readonly [number, number, number, number];
  readonly selectedGuideColor: readonly [number, number, number, number];
  readonly drawingGuideColor: readonly [number, number, number, number];
  readonly handleColor: readonly [number, number, number, number];
  readonly drawingHandleColor: readonly [number, number, number, number];
  shader(shaders: SceneShaders): ShaderSource;
}

export interface ParticleEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "particle";
  readonly kind: ParticleSceneEffect["kind"];
  readonly context: ParticleEffectContextDefinition | null;
  readonly maxParticleLifetime: number;
  readonly maxDensity: number;
  particleLifetime(speed: number): number;
  liveUniforms(effect: ParticleSceneEffect): Readonly<Record<string, number | readonly number[]>>;
}

export interface CloudEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-cloud";
  readonly kind: "cloud";
}

export interface AcidPoolEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "acid-pool";
}

export interface LavaPoolEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "lava-pool";
}

export interface IceFieldEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "ice-field";
}

export interface CreepingVinesEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "creeping-vines";
}

export interface UnderwaterCausticsEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "underwater-caustics";
}

export interface HeatShimmerEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-background";
  readonly kind: "heat-shimmer";
}

export interface RgbShiftEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-background";
  readonly kind: "rgb-shift";
}

export interface ArcLightningEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-path";
  readonly kind: "arc-lightning";
}

export interface SpiderWebsEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "spider-webs";
}

export type BackgroundEffectDefinition = HeatShimmerEffectDefinition | RgbShiftEffectDefinition;

export interface VortexEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-pool";
  readonly kind: "vortex";
}

export interface PortalEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-point";
  readonly kind: "portal";
}

export interface PathEffectDefinition extends EffectRendererDefinitionBase {
  readonly family: "procedural-path";
  readonly kind: "wall-of-fire";
  glowShader(shaders: SceneShaders): ShaderSource;
}

export type EffectRendererDefinition = ParticleEffectDefinition | CloudEffectDefinition | AcidPoolEffectDefinition | LavaPoolEffectDefinition | IceFieldEffectDefinition | CreepingVinesEffectDefinition | UnderwaterCausticsEffectDefinition | HeatShimmerEffectDefinition | RgbShiftEffectDefinition | ArcLightningEffectDefinition | SpiderWebsEffectDefinition | VortexEffectDefinition | PortalEffectDefinition | PathEffectDefinition;

interface ParticleEffectContextDefinition {
  readonly bytesPerParticle: number;
  shader(shaders: SceneShaders): ShaderSource;
  params(table: TableCamera, display: DisplayConfiguration, capacity: number): Readonly<Record<string, number | readonly number[]>>;
}

export function rainVanishingPoint(table: TableCamera, display: DisplayConfiguration): readonly [number, number] {
  return effectPerspectiveCenter(table, display);
}

const DEFINITIONS: Readonly<Record<SceneEffect["kind"], EffectRendererDefinition>> = Object.freeze({
  rain: {
    family: "particle",
    kind: "rain",
    blend: "premultiplied",
    context: {
      bytesPerParticle: 16,
      shader: (shaders) => shaders.rainContext,
      params: (table, display, capacity) => ({ vanishing_point: rainVanishingPoint(table, display), capacity }),
    },
    maxParticleLifetime: 1 / (0.5 * 0.45 * 0.48),
    maxDensity: 8,
    guideColor: [0.034, 0.302, 0.344, 0.42],
    selectedGuideColor: [0.114, 0.855, 0.95, 0.95],
    drawingGuideColor: [0.22, 1, 1, 1],
    handleColor: [0.18, 0.92, 1, 1],
    drawingHandleColor: [0.35, 1, 1, 1],
    shader: (shaders) => shaders.rain,
    particleLifetime: (speed) => 1 / (Math.max(speed, 0.5) * 0.45 * 0.48),
    liveUniforms: (effect) => ({ drop_size: effect.kind === "rain" ? Math.max(effect.dropSize, 0) : 0 }),
  },
  embers: {
    family: "particle",
    kind: "embers",
    blend: "additive",
    context: null,
    maxParticleLifetime: 3.6 / 0.25,
    maxDensity: 6,
    guideColor: [0.42, 0.16, 0.035, 0.42],
    selectedGuideColor: [1, 0.42, 0.12, 0.95],
    drawingGuideColor: [1, 0.64, 0.18, 1],
    handleColor: [1, 0.38, 0.1, 1],
    drawingHandleColor: [1, 0.72, 0.22, 1],
    shader: (shaders) => shaders.embers,
    particleLifetime: (speed) => 3.6 / Math.max(speed, 0.25),
    liveUniforms: (effect) => ({ particle_size: effect.kind === "embers" ? Math.max(effect.particleSize, 0) : 0 }),
  },
  fireflies: {
    family: "particle",
    kind: "fireflies",
    blend: "additive",
    context: null,
    maxParticleLifetime: 4.5 / 0.25,
    maxDensity: 4,
    guideColor: [0.34, 0.42, 0.12, 0.42],
    selectedGuideColor: [0.82, 1, 0.34, 0.95],
    drawingGuideColor: [0.9, 1, 0.45, 1],
    handleColor: [0.78, 0.98, 0.28, 1],
    drawingHandleColor: [0.94, 1, 0.5, 1],
    shader: (shaders) => shaders.fireflies,
    particleLifetime: (speed) => 4.5 / Math.max(speed, 0.25),
    liveUniforms: (effect) => ({ particle_size: effect.kind === "fireflies" ? Math.max(effect.particleSize, 0) : 0 }),
  },
  cloud: {
    family: "procedural-cloud",
    kind: "cloud",
    blend: "premultiplied",
    guideColor: [0.24, 0.25, 0.29, 0.5],
    selectedGuideColor: [0.72, 0.76, 0.84, 0.95],
    drawingGuideColor: [0.88, 0.9, 0.96, 1],
    handleColor: [0.66, 0.7, 0.78, 1],
    drawingHandleColor: [0.9, 0.92, 0.98, 1],
    shader: (shaders) => shaders.cloud,
  },
  "acid-pool": {
    family: "procedural-pool",
    kind: "acid-pool",
    blend: "premultiplied",
    guideColor: [0.16, 0.46, 0.12, 0.5],
    selectedGuideColor: [0.42, 0.95, 0.28, 0.95],
    drawingGuideColor: [0.58, 1, 0.38, 1],
    handleColor: [0.38, 0.9, 0.26, 1],
    drawingHandleColor: [0.62, 1, 0.42, 1],
    shader: (shaders) => shaders.acidPool,
  },
  "lava-pool": {
    family: "procedural-pool",
    kind: "lava-pool",
    blend: "premultiplied",
    guideColor: [0.48, 0.16, 0.04, 0.48],
    selectedGuideColor: [1, 0.45, 0.1, 0.95],
    drawingGuideColor: [1, 0.62, 0.18, 1],
    handleColor: [1, 0.38, 0.1, 1],
    drawingHandleColor: [1, 0.72, 0.24, 1],
    shader: (shaders) => shaders.lavaPool,
  },
  "ice-field": {
    family: "procedural-pool",
    kind: "ice-field",
    blend: "premultiplied",
    guideColor: [0.2, 0.48, 0.68, 0.5],
    selectedGuideColor: [0.6, 0.9, 1, 0.95],
    drawingGuideColor: [0.78, 0.96, 1, 1],
    handleColor: [0.48, 0.84, 0.98, 1],
    drawingHandleColor: [0.84, 0.97, 1, 1],
    shader: (shaders) => shaders.iceField,
  },
  vortex: {
    family: "procedural-pool",
    kind: "vortex",
    blend: "premultiplied",
    guideColor: [0.12, 0.32, 0.52, 0.5],
    selectedGuideColor: [0.36, 0.86, 1, 0.95],
    drawingGuideColor: [0.5, 0.94, 1, 1],
    handleColor: [0.3, 0.82, 1, 1],
    drawingHandleColor: [0.6, 0.96, 1, 1],
    shader: (shaders) => shaders.vortex,
  },
  "creeping-vines": {
    family: "procedural-pool",
    kind: "creeping-vines",
    blend: "premultiplied",
    guideColor: [0.18, 0.42, 0.12, 0.5],
    selectedGuideColor: [0.5, 0.95, 0.32, 0.95],
    drawingGuideColor: [0.68, 1, 0.42, 1],
    handleColor: [0.38, 0.88, 0.24, 1],
    drawingHandleColor: [0.72, 1, 0.48, 1],
    shader: (shaders) => shaders.creepingVines,
  },
  "underwater-caustics": {
    family: "procedural-pool",
    kind: "underwater-caustics",
    blend: {
      color: { src: "dst", dst: "one", op: "add" },
      alpha: { src: "zero", dst: "one", op: "add" },
    },
    guideColor: [0.1, 0.42, 0.58, 0.5],
    selectedGuideColor: [0.4, 0.88, 1, 0.95],
    drawingGuideColor: [0.55, 0.94, 1, 1],
    handleColor: [0.32, 0.82, 1, 1],
    drawingHandleColor: [0.64, 0.96, 1, 1],
    shader: (shaders) => shaders.underwaterCaustics,
  },
  "heat-shimmer": {
    family: "procedural-background",
    kind: "heat-shimmer",
    blend: "premultiplied",
    guideColor: [0.5, 0.3, 0.12, 0.48],
    selectedGuideColor: [1, 0.62, 0.24, 0.95],
    drawingGuideColor: [1, 0.74, 0.34, 1],
    handleColor: [1, 0.56, 0.2, 1],
    drawingHandleColor: [1, 0.78, 0.4, 1],
    shader: (shaders) => shaders.heatShimmer,
  },
  "rgb-shift": {
    family: "procedural-background",
    kind: "rgb-shift",
    blend: "premultiplied",
    guideColor: [0.32, 0.2, 0.5, 0.48],
    selectedGuideColor: [1, 0.38, 0.86, 0.95],
    drawingGuideColor: [0.45, 0.9, 1, 1],
    handleColor: [1, 0.32, 0.78, 1],
    drawingHandleColor: [0.55, 0.96, 1, 1],
    shader: (shaders) => shaders.rgbShift,
  },
  "arc-lightning": {
    family: "procedural-path",
    kind: "arc-lightning",
    blend: "additive",
    guideColor: [0.22, 0.38, 0.62, 0.5],
    selectedGuideColor: [0.68, 0.86, 1, 0.98],
    drawingGuideColor: [0.78, 0.92, 1, 1],
    handleColor: [0.56, 0.8, 1, 1],
    drawingHandleColor: [0.8, 0.94, 1, 1],
    shader: (shaders) => shaders.arcLightning,
  },
  "spider-webs": {
    family: "procedural-pool",
    kind: "spider-webs",
    blend: "premultiplied",
    guideColor: [0.38, 0.4, 0.46, 0.5],
    selectedGuideColor: [0.82, 0.88, 1, 0.95],
    drawingGuideColor: [0.9, 0.94, 1, 1],
    handleColor: [0.74, 0.82, 1, 1],
    drawingHandleColor: [0.92, 0.96, 1, 1],
    shader: (shaders) => shaders.spiderWebs,
  },
  portal: {
    family: "procedural-point",
    kind: "portal",
    blend: "premultiplied",
    guideColor: [0.34, 0.2, 0.58, 0.5],
    selectedGuideColor: [0.72, 0.55, 1, 0.95],
    drawingGuideColor: [0.84, 0.68, 1, 1],
    handleColor: [0.72, 0.52, 1, 1],
    drawingHandleColor: [0.9, 0.78, 1, 1],
    shader: (shaders) => shaders.portal,
  },
  "wall-of-fire": {
    family: "procedural-path",
    kind: "wall-of-fire",
    blend: "premultiplied",
    guideColor: [0.48, 0.15, 0.025, 0.55],
    selectedGuideColor: [1, 0.42, 0.08, 0.95],
    drawingGuideColor: [1, 0.72, 0.16, 1],
    handleColor: [1, 0.34, 0.06, 1],
    drawingHandleColor: [1, 0.78, 0.2, 1],
    shader: (shaders) => shaders.wallOfFire,
    glowShader: (shaders) => shaders.wallOfFireGlow,
  },
});

export function effectRendererDefinition(effect: SceneEffect): EffectRendererDefinition {
  return DEFINITIONS[effect.kind];
}

export function isParticleEffect(effect: SceneEffect): effect is ParticleSceneEffect {
  return effect.kind === "rain" || effect.kind === "embers" || effect.kind === "fireflies";
}
