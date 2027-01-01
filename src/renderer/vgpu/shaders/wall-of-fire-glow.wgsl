import { procedural_fbm3, procedural_gradient_noise } from "./procedural-noise.wgsl";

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
  transition: f32,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) path_distance: f32,
  @location(1) lateral: f32,
  @location(2) cap_amount: f32,
}

@vertex fn vs_main(
  @location(0) center_grid: vec2f,
  @location(1) extrusion: vec2f,
  @location(2) path_distance: f32,
  @location(3) lateral: f32,
  @location(4) path_offset: f32,
) -> VertexOutput {
  let point_grid = center_grid + extrusion * params.width * 0.72;
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  var output: VertexOutput;
  output.position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.path_distance = path_distance + path_offset * params.width * 0.72;
  output.lateral = lateral;
  output.cap_amount = abs(path_offset);
  return output;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.intensity <= 0.0 || params.transition <= 0.0) { discard; }
  let signed_side = select(-1.0, 1.0, input.lateral >= 0.0);
  let radius = abs(input.lateral);
  let phase = params.time * params.speed;
  let seed_phase = f32(params.seed & 1023u) * 0.00613592315;
  let finger = procedural_gradient_noise(
    vec2f(
      input.path_distance * 1.15 + signed_side * 5.3 + seed_phase * 3.0,
      radius * 0.72 - phase * 0.95 + signed_side * 1.7,
    ),
    params.seed,
    131u,
  );
  let billow = procedural_fbm3(
    vec2f(input.path_distance * 0.42 + signed_side * 3.1, radius * 0.8 - phase * 0.35),
    params.seed,
    79u,
  );
  // The glow follows the flickering flame outline instead of tracing a smooth ribbon.
  let edge = 0.72 - radius + (finger * 1.35 + billow * 0.9) * 0.32;
  let falloff = smoothstep(-0.12, 0.18, edge) * (1.0 - smoothstep(0.86, 1.0, radius));
  let cap_falloff = 1.0 - smoothstep(0.04, 1.0, input.cap_amount);
  let pulse = 0.72 + 0.28 * clamp(0.5 + 0.5 * billow, 0.0, 1.0);
  let alpha = clamp(params.opacity * params.intensity * params.transition * falloff * cap_falloff * pulse * 0.16, 0.0, 0.18);
  let glow_color = params.color * vec3f(0.38, 0.2, 0.12);
  return vec4f(glow_color * alpha, alpha);
}
