import { resolve } from "node:path";

import { prepareShader } from "@vgpu/wgsl/prepare";
import { resolveShader } from "@vgpu/wgsl/runtime";

import type { SceneShaders } from "../src/renderer/vgpu/scene-shaders";

export async function loadSceneShaders(): Promise<SceneShaders> {
  const shaderDirectory = resolve("src/renderer/vgpu/shaders");
  const particleShaderDirectory = resolve("src/renderer/particles/wgsl");
  const load = async (directory: string, name: string) =>
    prepareShader(await resolveShader({ entry: resolve(directory, name), validate: "off" }));
  const loadScene = (name: string) => load(shaderDirectory, name);
  const loadParticle = (name: string) => load(particleShaderDirectory, name);
  const [assets, fogMask, fogComposite, fogFeather, fogGuide, fogHandle, lightAccumulation, lightGuide, composite, visionMask, present, radianceCascade, radianceResolve, rain, rainContext, embers, fireflies, cloud, acidPool, lavaPool, iceField, creepingVines, underwaterCaustics, heatShimmer, rgbShift, arcLightning, spiderWebs, vortex, portal, wallOfFire, wallOfFireGlow, sceneCopy, particleStateUpdate, particleSpawn, particleSteadyStateUpdate, particleSteadyStateFill, particleRetimeLifetime] =
    await Promise.all([
      loadScene("assets.wgsl"),
      loadScene("fog-mask.wgsl"),
      loadScene("fog-composite.wgsl"),
      loadScene("fog-feather.wgsl"),
      loadScene("fog-guide.wgsl"),
      loadScene("fog-handle.wgsl"),
      loadScene("light-accumulation.wgsl"),
      loadScene("light-guide.wgsl"),
      loadScene("composite.wgsl"),
      loadScene("vision-mask.wgsl"),
      loadScene("present.wgsl"),
      loadScene("radiance-cascade.wgsl"),
      loadScene("radiance-resolve.wgsl"),
      loadScene("rain.wgsl"),
      loadScene("rain-context.wgsl"),
      loadScene("embers.wgsl"),
      loadScene("fireflies.wgsl"),
      loadScene("cloud.wgsl"),
      loadScene("acid-pool.wgsl"),
      loadScene("lava-pool.wgsl"),
      loadScene("ice-field.wgsl"),
      loadScene("creeping-vines.wgsl"),
      loadScene("underwater-caustics.wgsl"),
      loadScene("heat-shimmer.wgsl"),
      loadScene("rgb-shift.wgsl"),
      loadScene("arc-lightning.wgsl"),
      loadScene("spider-webs.wgsl"),
      loadScene("vortex.wgsl"),
      loadScene("portal.wgsl"),
      loadScene("wall-of-fire.wgsl"),
      loadScene("wall-of-fire-glow.wgsl"),
      loadScene("scene-copy.wgsl"),
      loadParticle("state-update.wgsl"),
      loadParticle("spawn.wgsl"),
      loadParticle("steady-state-update.wgsl"),
      loadParticle("steady-state-fill.wgsl"),
      loadParticle("retime-lifetime.wgsl"),
    ]);
  return {
    particleEmitter: {
      stateUpdate: particleStateUpdate,
      spawn: particleSpawn,
      steadyStateUpdate: particleSteadyStateUpdate,
      steadyStateFill: particleSteadyStateFill,
      retimeLifetime: particleRetimeLifetime,
    },
    assets, fogMask, fogComposite, fogFeather, fogGuide, fogHandle, lightAccumulation, lightGuide,
    composite, visionMask, present, radianceCascade, radianceResolve, rain, rainContext, embers, fireflies, cloud, acidPool, lavaPool, iceField, creepingVines, underwaterCaustics, heatShimmer, rgbShift, arcLightning, spiderWebs, vortex, portal, wallOfFire, wallOfFireGlow, sceneCopy,
  };
}
