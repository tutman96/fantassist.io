import { effect_perspective_project, effect_perspective_scale } from "./effect-perspective.wgsl";
import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { VgpuParticle, particle_alpha_envelope, particle_is_alive } from "../../particles/wgsl/particle-library.wgsl";
import { particle_normalized_age, particle_random, particle_spawn_2d } from "../../particles/wgsl/particle-library.wgsl";

// Fireflies hover and wander over an authored polygon as slow, curling points of light.
// Each particle orbits its seeded spawn point while curl-noise advection bends the loop,
// and the shared effect perspective projects hover depth and glow scale.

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
  @location(2) @interpolate(flat) state: vec4f,
}

fn firefly_hash_channel(seed: u32) -> u32 {
  var value = seed;
  value = (value ^ (value >> 16u)) * 0x7feb352du;
  value = (value ^ (value >> 15u)) * 0x846ca68bu;
  return value ^ (value >> 16u);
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
  let orbit_angle = particle_random(particle.initialization_seed, 47u) * 6.28318530718;
  let orbit_radius = 0.16 + 0.5 * particle_random(particle.initialization_seed, 31u);
  let orbit_rate = 0.35 + 0.55 * particle_random(particle.initialization_seed, 37u);
  let orbit_phase = orbit_angle + phase * orbit_rate * 6.28318530718;
  let orbit_envelope = 0.4 + 0.6 * sin(3.14159265 * clamp(phase, 0.0, 1.0));
  let flow_offset = vec2f(
    particle_random(particle.initialization_seed, 41u),
    particle_random(particle.initialization_seed, 43u),
  ) * 3.1;
  let curl_seed = u32(params.seed) ^ firefly_hash_channel(particle.initialization_seed);
  let curl_phase = params.time * 0.35 + phase * 0.25;
  let curl = procedural_curl2(spawn_grid * 0.38 + flow_offset, curl_phase, curl_seed);
  let curl_strength = 0.14 + 0.26 * particle_random(particle.initialization_seed, 53u);
  let table_center_grid = spawn_grid
    + vec2f(cos(orbit_phase), sin(orbit_phase)) * orbit_radius * orbit_envelope
    + curl * curl_strength * (0.4 + 0.6 * phase);
  let lift_depth = 0.04 + 0.14 * clamp(phase, 0.0, 1.0) + 0.03 * sin(orbit_phase * 2.0);
  let center_grid = effect_perspective_project(table_center_grid, params.perspective_center, lift_depth);
  let size_random = 0.65 + 0.7 * particle_random(particle.initialization_seed, 13u);
  let radius = max(0.012, params.particle_size * size_random * effect_perspective_scale(lift_depth));
  let blink_phase = particle_random(particle.initialization_seed, 71u) * 6.28318530718;
  let blink_rate = 0.35 + 0.55 * particle_random(particle.initialization_seed, 89u);
  let blink_wave = sin(params.time * blink_rate * 3.6 + blink_phase);
  let blink = mix(0.1, 1.0, smoothstep(-0.35, 0.55, blink_wave));
  let extent = radius * 5.0;
  let point_grid = center_grid + corners[vertex_index] * extent;
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  let enabled = select(0.0, 1.0, particle_is_alive(particle, params.time) && phase < 1.0);
  var output: VertexOutput;
  let clip_position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.position = select(vec4f(2.0, 2.0, 0.0, 1.0), clip_position, enabled > 0.0);
  output.point_grid = point_grid;
  output.center_grid = center_grid;
  output.state = vec4f(phase, radius, blink, enabled);
  return output;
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
  if (!inside_polygon(input.point_grid)) { discard; }
  let normalized = (input.point_grid - input.center_grid) / input.state.y;
  let distance_squared = dot(normalized, normalized);
  let core = exp(-3.4 * distance_squared);
  let halo = exp(-0.34 * distance_squared) * 0.22;
  let envelope = particle_alpha_envelope(input.state.x, 0.12, 0.7, 0.95);
  let strength = (core + halo) * envelope * input.state.z * input.state.w;
  let alpha = clamp(params.opacity * strength, 0.0, 1.0);
  let hot_color = mix(params.color, vec3f(1.0, 0.98, 0.72), clamp(core * 0.75, 0.0, 1.0));
  return vec4f(hot_color * alpha, alpha);
}
