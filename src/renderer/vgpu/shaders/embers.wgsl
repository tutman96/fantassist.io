import { blackbodyChroma, blackbodyLuminance } from "./blackbody-color.wgsl";
import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { effect_perspective_project, effect_perspective_scale } from "./effect-perspective.wgsl";
import { VgpuParticle, particle_alpha_envelope, particle_is_alive } from "../../particles/wgsl/particle-library.wgsl";
import { particle_normalized_age, particle_random, particle_spawn_2d } from "../../particles/wgsl/particle-library.wgsl";

// Ember motion and cooling follow the spark model from the vgpu `example:campfire` (adapted MIT,
// Copyright (c) 2025 Vercel, Inc.): hot sparks leave short streaks along their velocity and cool
// through a blackbody temperature range. Curl-noise convection follows `primitive:curl-noise`.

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
  seed: f32,
  opacity: f32,
  particle_size: f32,
  polygon_vertex_count: u32,
  emitter_min: vec2f,
  emitter_max: vec2f,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> polygon_vertices: array<vec2f>;
@group(0) @binding(2) var<storage, read> particles: array<VgpuParticle>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) point_grid: vec2f,
  @location(1) @interpolate(flat) center_grid: vec2f,
  @location(2) @interpolate(flat) spawn_grid: vec2f,
  @location(3) @interpolate(flat) state: vec4f,
  @location(4) @interpolate(flat) tangent: vec2f,
  @location(5) @interpolate(flat) stretch: f32,
}

@vertex fn vs_main(
  @builtin(vertex_index) vertex_index: u32,
  @builtin(instance_index) instance_index: u32,
) -> VertexOutput {
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let particle = particles[instance_index];
  let phase = particle_normalized_age(particle, params.time);
  let spawn_grid = particle_spawn_2d(particle.initialization_seed, params.emitter_min, params.emitter_max);
  let drift_angle = particle_random(particle.initialization_seed, 47u) * 6.28318530718;
  let drift_direction = vec2f(cos(drift_angle), sin(drift_angle));
  let drift_tangent = vec2f(-drift_direction.y, drift_direction.x);
  let drift_random = 0.25 + 1.0 * particle_random(particle.initialization_seed, 31u);
  let drift_distance = drift_random * phase;
  let swirl_offset = vec2f(
    particle_random(particle.initialization_seed, 41u),
    particle_random(particle.initialization_seed, 43u),
  ) * 3.1;
  let curl_seed = u32(params.seed) ^ particle_hash_channel(particle.initialization_seed);
  let curl_scale = 0.44;
  let curl_phase = params.time * 0.28 + phase * 0.22;
  let leading_point = spawn_grid + drift_direction * drift_distance * 0.6;
  let curl_here = procedural_curl2(spawn_grid * curl_scale + swirl_offset, curl_phase, curl_seed);
  let curl_there = procedural_curl2(leading_point * curl_scale + swirl_offset, curl_phase, curl_seed + 7u);
  let curl_strength = 0.35 + 0.65 * particle_random(particle.initialization_seed, 53u);
  let curl_push = (curl_here * 0.65 + curl_there * 0.35) * curl_strength;
  let sway_phase = particle_random(particle.initialization_seed, 71u) * 6.28318530718;
  let sway_frequency = 0.65 + 0.85 * particle_random(particle.initialization_seed, 89u);
  let sway = sin(sway_phase + phase * sway_frequency * 6.28318530718) * 0.06 * phase;
  // In a top-down view, vertical lift reads as slight growth while convection supplies planar drift.
  let table_center_grid = spawn_grid + drift_direction * drift_distance
    + drift_tangent * sway + curl_push * (0.25 + 1.0 * phase);
  let lift_depth = mix(0.0, 0.3, smoothstep(0.0, 0.8, phase));
  let center_grid = effect_perspective_project(table_center_grid, params.perspective_center, lift_depth);
  let flow_direction = drift_direction * drift_random + curl_push * (0.4 + 0.8 * phase);
  let flow_length = length(flow_direction);
  let tangent = select(drift_direction, flow_direction / max(flow_length, 0.0001), flow_length > 0.0001);
  let across = vec2f(-tangent.y, tangent.x);
  let size_random = 0.55 + 0.9 * particle_random(particle.initialization_seed, 13u);
  let flicker = 0.84 + 0.16 * sin(sway_phase + params.time * (7.0 + 5.0 * particle_random(particle.initialization_seed, 109u)));
  let lift_scale = effect_perspective_scale(lift_depth);
  let radius = max(0.012, params.particle_size * size_random * lift_scale);
  let stretch = 0.9 + 1.7 * particle_random(particle.initialization_seed, 37u) * smoothstep(0.0, 0.3, phase);
  let extent = radius * 4.5;
  let corner = corners[vertex_index];
  let point_grid = center_grid + tangent * corner.x * extent * stretch + across * corner.y * extent;
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  let enabled = select(0.0, 1.0, particle_is_alive(particle, params.time) && phase < 1.0);
  var output: VertexOutput;
  let clip_position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.position = select(vec4f(2.0, 2.0, 0.0, 1.0), clip_position, enabled > 0.0);
  output.point_grid = point_grid;
  output.center_grid = center_grid;
  output.spawn_grid = spawn_grid;
  output.state = vec4f(phase, radius, flicker, enabled);
  output.tangent = tangent;
  output.stretch = max(stretch, 0.5);
  return output;
}

// Mix the per-particle seed into the scene seed so each spark samples a different eddy field.
fn particle_hash_channel(seed: u32) -> u32 {
  var value = seed;
  value = (value ^ (value >> 16u)) * 0x7feb352du;
  value = (value ^ (value >> 15u)) * 0x846ca68bu;
  return value ^ (value >> 16u);
}

fn inside_polygon(point: vec2f) -> bool {
  var inside = false;
  var previous = params.polygon_vertex_count - 1u;
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    let a = polygon_vertices[index];
    let b = polygon_vertices[previous];
    if ((a.y > point.y) != (b.y > point.y)) {
      let crossing_x = (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
      if (point.x < crossing_x) { inside = !inside; }
    }
    previous = index;
  }
  return inside;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (!inside_polygon(input.spawn_grid)) { discard; }
  let across_axis = vec2f(-input.tangent.y, input.tangent.x);
  let delta = input.point_grid - input.center_grid;
  let along = dot(delta, input.tangent) / (input.state.y * input.stretch);
  let across = dot(delta, across_axis) / input.state.y;
  let distance_squared = along * along + across * across;
  let core = exp(-2.6 * distance_squared);
  let halo = exp(-0.34 * distance_squared) * 0.2;
  // A bright head pulls forward while the trailing half fades like a short-exposure spark streak.
  let head_distance = (along - 0.45) * (along - 0.45) + across * across;
  let head_core = exp(-3.4 * head_distance) * 0.55;
  let tail_fade = mix(0.45, 1.0, smoothstep(-2.2, 0.65, along));
  let envelope = particle_alpha_envelope(input.state.x, 0.06, 0.68, 0.96);
  let strength = ((core + halo) * tail_fade + head_core) * envelope * input.state.z * input.state.w;
  let alpha = clamp(params.opacity * strength, 0.0, 1.0);
  // Campfire-style cooling: newly born sparks burn hottest and settle toward deep authored orange.
  let left = clamp(1.0 - input.state.x, 0.0, 1.0);
  let kelvin = mix(980.0, 1480.0, sqrt(left));
  let reference = 1300.0;
  let reference_chroma = max(blackbodyChroma(reference), vec3f(0.0001));
  let chroma = clamp(blackbodyChroma(kelvin) / reference_chroma, vec3f(0.38), vec3f(1.7));
  let luminance = clamp(blackbodyLuminance(kelvin, reference), 0.42, 1.45);
  let tint = params.color * chroma;
  let ember_color = min(tint * luminance, vec3f(1.0));
  let hot_mix = clamp(core * 0.32 + head_core * 0.55, 0.0, 0.75);
  let hot_color = min(tint * (luminance + 0.85 * hot_mix), vec3f(1.0));
  let color = mix(ember_color, hot_color, hot_mix);
  return vec4f(color * alpha, alpha);
}
