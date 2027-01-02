import type { ShaderSource } from "vgpu";
import type { ParticleEmitterShaders } from "../particles/particle-emitter";

export interface SceneShaders {
  readonly particleEmitter: ParticleEmitterShaders;
  readonly assets: ShaderSource;
  readonly fogMask: ShaderSource;
  readonly fogComposite: ShaderSource;
  readonly fogFeather: ShaderSource;
  readonly fogGuide: ShaderSource;
  readonly fogHandle: ShaderSource;
  readonly lightAccumulation: ShaderSource;
  readonly lightGuide: ShaderSource;
  readonly composite: ShaderSource;
  readonly visionMask: ShaderSource;
  readonly present: ShaderSource;
  readonly radianceCascade: ShaderSource;
  readonly radianceResolve: ShaderSource;
  readonly rain: ShaderSource;
  readonly rainContext: ShaderSource;
  readonly embers: ShaderSource;
  readonly fireflies: ShaderSource;
  readonly cloud: ShaderSource;
  readonly acidPool: ShaderSource;
  readonly lavaPool: ShaderSource;
  readonly iceField: ShaderSource;
  readonly vortex: ShaderSource;
  readonly portal: ShaderSource;
  readonly creepingVines: ShaderSource;
  readonly underwaterCaustics: ShaderSource;
  readonly heatShimmer: ShaderSource;
  readonly rgbShift: ShaderSource;
  readonly arcLightning: ShaderSource;
  readonly spiderWebs: ShaderSource;
  readonly wallOfFire: ShaderSource;
  readonly wallOfFireGlow: ShaderSource;
  readonly sceneCopy: ShaderSource;
}
