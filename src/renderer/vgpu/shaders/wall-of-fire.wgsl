import { blackbodyChroma, blackbodyLuminance } from "./blackbody-color.wgsl";
import { procedural_fbm3, procedural_gradient_noise } from "./procedural-noise.wgsl";

// The flame palette follows the temperature/soot model from the vgpu `example:campfire`
// (adapted MIT, Copyright (c) 2025 Vercel, Inc.): gas cools from a bright core toward a dark,
// smoky edge, with colour and luminance driven by blackbody temperature in kelvin.

struct Params {
  target_size: vec2f,
  grid_to_target_offset: vec2f,
  target_to_grid_offset: vec2f,
  content_min: vec2f,
  content_max: vec2f,
  table_min: vec2f,
  table_max: vec2f,
  pixels_per_grid: f32,
  perspective_center: vec2f,
  time: f32,
  seed: u32,
  opacity: f32,
  width: f32,
  intensity: f32,
  speed: f32,
  turbulence: f32,
  transition: f32,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) point_grid: vec2f,
  @location(1) path_distance: f32,
  @location(2) lateral: f32,
}

@vertex fn vs_main(
  @location(0) center_grid: vec2f,
  @location(1) extrusion: vec2f,
  @location(2) path_distance: f32,
  @location(3) lateral: f32,
  @location(4) path_offset: f32,
) -> VertexOutput {
  let point_grid = center_grid + extrusion * params.width * 0.5;
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  var output: VertexOutput;
  output.position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.point_grid = point_grid;
  output.path_distance = path_distance + path_offset * params.width * 0.5;
  output.lateral = lateral;
  return output;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.intensity <= 0.0 || params.transition <= 0.0) { discard; }
  let signed_side = select(-1.0, 1.0, input.lateral >= 0.0);
  let radius = abs(input.lateral);
  let phase = params.time * params.speed;
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let seed_phase = f32(params.seed & 1023u) * 0.00613592315;
  let along = input.path_distance;
  let heat_wave = 0.5 + 0.5 * sin(along * 0.42 + seed_phase * 7.0 - phase * 0.85 + signed_side * 0.6);
  let flow = vec2f(
    along * 0.65 + signed_side * 7.13 + seed_phase * 1.7,
    radius * 0.55 - phase * 0.8 + signed_side * 2.3,
  );
  // Advected gas circulation: slow billows warp the path, while narrow fingers lick outward.
  let swirl = vec2f(
    procedural_gradient_noise(flow * 0.5 + vec2f(4.3, phase * 0.23), params.seed, 19u),
    procedural_gradient_noise(flow * 0.5 + vec2f(17.1, -phase * 0.27), params.seed, 47u),
  );
  let along_warped = along + swirl.x * turbulence * 1.2;
  let radial_warped = radius + swirl.y * turbulence * 0.25;
  let finger_coord = vec2f(
    along_warped * 1.15 + signed_side * 5.3 + seed_phase * 3.0,
    radial_warped * 0.72 - phase * 0.95 + signed_side * 1.7,
  );
  let finger = procedural_gradient_noise(finger_coord, params.seed, 131u);
  let finger_fine = procedural_gradient_noise(finger_coord * vec2f(2.15, 1.25) + vec2f(8.7, -phase * 0.55), params.seed, 163u);
  let billow = procedural_fbm3(
    vec2f(along_warped * 0.42 + signed_side * 3.1, radial_warped * 0.8 - phase * 0.35),
    params.seed,
    79u,
  );
  let flame_height = 0.44 - radius
    + (finger * 1.35 + finger_fine * 0.65 + billow * 0.9) * mix(0.55, 1.25, turbulence)
    + (heat_wave - 0.5) * 0.16;
  // The root keeps the flame attached along its center; tongues stretch out across the width.
  let root = 1.0 - smoothstep(0.09, 0.26, radius + abs(finger) * 0.025);
  let erosion = flame_height + root * 0.22;
  let support = 1.0 - smoothstep(0.88, 0.995, radius);
  let aa = max(fwidth(erosion) * 1.25, 0.008);
  var outer = smoothstep(-aa, aa, erosion) * support;
  // Soot/smoke extinction just outside the flame, dark and warm.
  let smoke = smoothstep(-0.16, -0.01, erosion) * (1.0 - outer) * support * mix(0.08, 0.2, turbulence);
  outer = max(outer, root * support);
  let core_boil = clamp(0.5 + 0.5 * billow + 0.15 * finger, 0.0, 1.0);
  let heat = clamp(erosion * 0.75 + core_boil * 0.18 + root * 0.22, 0.0, 1.0);
  let temperature_heat = smoothstep(0.18, 0.95, heat * mix(0.85, 1.05, core_boil));
  let kelvin = mix(900.0, 2250.0, temperature_heat);
  let reference = 1700.0;
  let reference_chroma = max(blackbodyChroma(reference), vec3f(0.0001));
  let chroma = clamp(blackbodyChroma(kelvin) / reference_chroma, vec3f(0.28), vec3f(1.5));
  let luminance = clamp(blackbodyLuminance(kelvin, reference), 0.25, 1.35);
  let hot_color = min(params.color * chroma * luminance, vec3f(1.0));
  let ember_color = params.color * vec3f(0.34, 0.11, 0.045);
  let smoke_color = params.color * vec3f(0.1, 0.055, 0.035);
  let flame_color = mix(ember_color, hot_color, smoothstep(0.0, 0.35, temperature_heat));
  let flicker = 0.78 + 0.22 * clamp(billow * 0.5 + 0.5, 0.0, 1.0);
  let strength = params.opacity * params.intensity * params.transition * flicker;
  let alpha = clamp((outer + smoke) * strength, 0.0, 0.96);
  let visible_color = flame_color * outer + smoke_color * smoke;
  return vec4f(visible_color * strength, alpha);
}
