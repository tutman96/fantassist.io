import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// RGB Shift: a background-sampling chromatic aberration effect that separates the red
// and blue channels of the underlying map inside its polygon without covering it.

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
  intensity: f32,
  pool_scale: f32,
  speed: f32,
  turbulence: f32,
  transition: f32,
  polygon_vertex_count: u32,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> polygon_vertices: array<vec2f>;
@group(0) @binding(2) var scene: texture_2d<f32>;
@group(0) @binding(3) var texture_sampler: sampler;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) point_grid: vec2f,
}

@vertex fn vs_main(@location(0) point_grid: vec2f) -> VertexOutput {
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  var output: VertexOutput;
  output.position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.point_grid = point_grid;
  return output;
}

fn polygon_edge_distance(point: vec2f) -> f32 {
  var closest = 1e20;
  var previous = params.polygon_vertex_count - 1u;
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    let start = polygon_vertices[previous];
    let end = polygon_vertices[index];
    let segment = end - start;
    let amount = clamp(dot(point - start, segment) / max(dot(segment, segment), 0.000001), 0.0, 1.0);
    closest = min(closest, length(point - (start + segment * amount)));
    previous = index;
  }
  return closest;
}

fn polygon_center() -> vec2f {
  var total = vec2f(0.0);
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    total += polygon_vertices[index];
  }
  return total / max(f32(params.polygon_vertex_count), 1.0);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0 || params.opacity <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let intensity = clamp(params.intensity, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let drift = vec2f(phase * 0.24, -phase * 0.31);
  let domain = base + drift;

  let bend = vec2f(
    procedural_fbm3(domain * 0.72 + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_fbm3(domain * 0.72 + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let churn = procedural_curl2(domain * 0.95 + vec2f(3.7, 8.1), phase * 0.5, params.seed);
  let pulse_field = clamp(0.5 + 0.5 * procedural_gradient_noise(domain * 0.85 + vec2f(9.2, 4.4), params.seed, 73u), 0.0, 1.0);

  let center = polygon_center();
  let radial_delta = input.point_grid - center;
  let radial_angle = atan2(radial_delta.y, radial_delta.x);
  let angle = radial_angle + (bend.x * 0.7 + churn.y * 0.55) * mix(0.25, 1.0, turbulence);
  let direction = vec2f(cos(angle), sin(angle));

  let edge_distance = polygon_edge_distance(input.point_grid);
  let edge_fade = smoothstep(0.0, 0.16, edge_distance);
  let amplitude = intensity * mix(0.14, 0.62, turbulence) * (0.7 + 0.3 * pulse_field) * edge_fade;
  let offset_grid = direction * amplitude;

  let pixel_position = input.point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  let pixel_offset = offset_grid * params.pixels_per_grid;
  let uv_center = clamp(pixel_position / params.target_size, vec2f(0.0), vec2f(1.0));
  let uv_red = clamp((pixel_position + pixel_offset) / params.target_size, vec2f(0.0), vec2f(1.0));
  let uv_blue = clamp((pixel_position - pixel_offset) / params.target_size, vec2f(0.0), vec2f(1.0));

  let red_sample = textureSampleLevel(scene, texture_sampler, uv_red, 0.0).r;
  let green_sample = textureSampleLevel(scene, texture_sampler, uv_center, 0.0).g;
  let blue_sample = textureSampleLevel(scene, texture_sampler, uv_blue, 0.0).b;
  let shifted = vec3f(red_sample, green_sample, blue_sample);

  // Authored color acts as an optional prism tint; white preserves the split channels.
  let color = shifted * mix(vec3f(1.0), params.color, 0.35 * intensity);

  let mask = smoothstep(0.0, 0.045, edge_distance);
  let alpha = clamp(params.opacity * params.transition * mask, 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
