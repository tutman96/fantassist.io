import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Heat Shimmer: a background-sampling refraction effect that bends and ripples the
// underlying map inside its authored polygon without covering the map with opaque color.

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

  // Hot air rises: advect the noise field upward while low-frequency curls bend the
  // rising columns into wavering heat waves that stay anchored in scene space.
  let rise = vec2f(0.0, -phase * 0.42);
  let domain = base + rise;
  let swell = vec2f(
    procedural_fbm3(domain * 0.72 + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_fbm3(domain * 0.72 + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let ripple = vec2f(
    procedural_gradient_noise(domain * 1.55 + vec2f(4.1, 11.7), params.seed, 73u),
    procedural_gradient_noise(domain * 1.35 + vec2f(13.4, 2.8), params.seed, 97u),
  );
  let churn = procedural_curl2(domain * 1.05 + vec2f(3.7, 8.1), phase * 0.55, params.seed);
  let wave = swell * mix(0.7, 1.1, turbulence)
    + ripple * mix(0.28, 0.55, turbulence)
    + churn * mix(0.16, 0.42, turbulence);
  let wave_unit = wave / max(1.0, length(wave));

  let edge_distance = polygon_edge_distance(input.point_grid);
  let edge_fade = smoothstep(0.0, 0.12, edge_distance);
  let amplitude = intensity * mix(0.1, 0.3, turbulence) * edge_fade;
  let displacement_grid = wave_unit * amplitude;

  let pixel_position = input.point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  let sample_uv = clamp((pixel_position + displacement_grid * params.pixels_per_grid) / params.target_size, vec2f(0.0), vec2f(1.0));
  let source = textureSampleLevel(scene, texture_sampler, sample_uv, 0.0);

  // Keep the map palette intact while a subtle warm tint sells the hot air. Dark areas
  // stay dark so the effect never paints a visible patch over fog or empty background.
  let tint = params.color;
  let color = source.rgb * mix(vec3f(1.0), tint, 0.45 * intensity);

  let mask = smoothstep(0.0, 0.045, edge_distance);
  let alpha = clamp(params.opacity * params.transition * mask, 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
