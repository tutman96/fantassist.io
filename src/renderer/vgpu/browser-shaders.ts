import assets from "./shaders/assets.wgsl";
import particleRetimeLifetime from "../particles/wgsl/retime-lifetime.wgsl";
import particleSpawn from "../particles/wgsl/spawn.wgsl";
import particleStateUpdate from "../particles/wgsl/state-update.wgsl";
import particleSteadyStateFill from "../particles/wgsl/steady-state-fill.wgsl";
import particleSteadyStateUpdate from "../particles/wgsl/steady-state-update.wgsl";
import composite from "./shaders/composite.wgsl";
import fogMask from "./shaders/fog-mask.wgsl";
import fogComposite from "./shaders/fog-composite.wgsl";
import fogFeather from "./shaders/fog-feather.wgsl";
import fogGuide from "./shaders/fog-guide.wgsl";
import fogHandle from "./shaders/fog-handle.wgsl";
import lightAccumulation from "./shaders/light-accumulation.wgsl";
import lightGuide from "./shaders/light-guide.wgsl";
import present from "./shaders/present.wgsl";
import visionMask from "./shaders/vision-mask.wgsl";
import radianceCascade from "./shaders/radiance-cascade.wgsl";
import radianceResolve from "./shaders/radiance-resolve.wgsl";
import rain from "./shaders/rain.wgsl";
import rainContext from "./shaders/rain-context.wgsl";
import embers from "./shaders/embers.wgsl";
import fireflies from "./shaders/fireflies.wgsl";
import cloud from "./shaders/cloud.wgsl";
import acidPool from "./shaders/acid-pool.wgsl";
import lavaPool from "./shaders/lava-pool.wgsl";
import iceField from "./shaders/ice-field.wgsl";
import vortex from "./shaders/vortex.wgsl";
import portal from "./shaders/portal.wgsl";
import creepingVines from "./shaders/creeping-vines.wgsl";
import underwaterCaustics from "./shaders/underwater-caustics.wgsl";
import heatShimmer from "./shaders/heat-shimmer.wgsl";
import rgbShift from "./shaders/rgb-shift.wgsl";
import arcLightning from "./shaders/arc-lightning.wgsl";
import spiderWebs from "./shaders/spider-webs.wgsl";
import wallOfFire from "./shaders/wall-of-fire.wgsl";
import wallOfFireGlow from "./shaders/wall-of-fire-glow.wgsl";
import sceneCopy from "./shaders/scene-copy.wgsl";

export const browserSceneShaders = {
  particleEmitter: {
    stateUpdate: particleStateUpdate,
    spawn: particleSpawn,
    steadyStateUpdate: particleSteadyStateUpdate,
    steadyStateFill: particleSteadyStateFill,
    retimeLifetime: particleRetimeLifetime,
  },
  assets,
  composite,
  visionMask,
  fogMask,
  fogComposite,
  fogFeather,
  fogGuide,
  fogHandle,
  lightAccumulation,
  lightGuide,
  present,
  radianceCascade,
  radianceResolve,
  rain,
  rainContext,
  embers,
  fireflies,
  cloud,
  acidPool,
  lavaPool,
  iceField,
  vortex,
  portal,
  creepingVines,
  underwaterCaustics,
  heatShimmer,
  rgbShift,
  arcLightning,
  spiderWebs,
  wallOfFire,
  wallOfFireGlow,
  sceneCopy,
};
