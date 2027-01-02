import { procedural_hash_u32 } from "./procedural-noise.wgsl";

// Arc Lightning: a polygonal storm of jagged, branching electric bolts that restrike
// across the authored area on discrete ticks and additively flash over the scene.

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

fn arc_hash(bolt: u32, tick: u32, channel: u32) -> f32 {
  let mixed = (bolt * 0x9e3779b9u)
    ^ (tick * 0x85ebca6bu)
    ^ params.seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

fn polygon_center() -> vec2f {
  var total = vec2f(0.0);
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    total += polygon_vertices[index];
  }
  return total / max(f32(params.polygon_vertex_count), 1.0);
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

fn segment_distance(point: vec2f, start: vec2f, end: vec2f) -> f32 {
  let delta = end - start;
  let amount = clamp(dot(point - start, delta) / max(dot(delta, delta), 0.000001), 0.0, 1.0);
  return length(point - (start + delta * amount));
}

fn arc_anchor(center: vec2f, bolt: u32, tick: u32, channel: u32, reach_min: f32, reach_max: f32) -> vec2f {
  let count = max(params.polygon_vertex_count, 1u);
  let edge_index = u32(arc_hash(bolt, tick, channel) * f32(count)) % count;
  let next_index = (edge_index + 1u) % count;
  let amount = arc_hash(bolt, tick, channel + 1u);
  let boundary = mix(polygon_vertices[edge_index], polygon_vertices[next_index], amount);
  let reach = mix(reach_min, reach_max, arc_hash(bolt, tick, channel + 2u));
  return mix(center, boundary, reach);
}

// Approximate a jagged polyline bolt by measuring distance to its displaced segments.
// Endpoints stay pinned while interior points jitter deterministically per tick.
fn bolt_distance(point: vec2f, start: vec2f, end: vec2f, segments: u32, jag: f32, bolt: u32, tick: u32) -> f32 {
  let delta = end - start;
  let length_sq = max(dot(delta, delta), 0.000001);
  let normal = vec2f(-delta.y, delta.x) / sqrt(length_sq);
  let arc_scale = clamp(params.pool_scale / 3.0, 0.35, 2.5);
  var closest = 1e20;
  var previous = start;
  for (var index = 1u; index <= segments; index++) {
    let amount = f32(index) / f32(segments);
    let jitter = (arc_hash(bolt, tick, 180u + index) * 2.0 - 1.0) * jag * arc_scale;
    let envelope = sin(amount * 3.14159265);
    let point_here = mix(start, end, amount) + normal * jitter * envelope;
    closest = min(closest, segment_distance(point, previous, point_here));
    previous = point_here;
  }
  return closest;
}

fn bolt_contribution(point: vec2f, center: vec2f, bolt: u32, phase: f32, segments: u32, reach_min: f32, reach_max: f32) -> vec2f {
  let tick = u32(max(floor(phase * 12.0 + f32(bolt) * 0.37), 0.0));
  let presence = arc_hash(bolt, tick, 13u);
  let flicker = arc_hash(bolt, tick, 17u);
  let start = arc_anchor(center, bolt, tick, 31u, reach_min, reach_max);
  let end = arc_anchor(center, bolt, tick, 53u, reach_min, reach_max);
  let jag = mix(0.16, 0.5, clamp(params.turbulence, 0.0, 1.0));
  let distance = bolt_distance(point, start, end, segments, jag, bolt, tick);
  let width = mix(0.03, 0.068, params.intensity) * (0.75 + 0.5 * presence);
  let core = exp(-(distance * distance) / max(width * width, 0.00001));
  let glow = exp(-distance * 5.5) * 0.34 + exp(-distance * 11.0) * 0.18;
  let strength = mix(0.42, 1.0, presence) * mix(0.72, 1.0, flicker);
  return vec2f(core * strength, glow * strength);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0 || params.opacity <= 0.0 || params.intensity <= 0.0) { discard; }
  let edge = smoothstep(0.0, 0.055, polygon_edge_distance(input.point_grid));
  if (edge <= 0.0) { discard; }
  let center = polygon_center();
  let phase = params.time * params.speed;
  let turbulence = clamp(params.turbulence, 0.0, 1.0);

  // Three long main bolts and two shorter forks restrike at staggered cadences.
  let main_0 = bolt_contribution(input.point_grid, center, 0u, phase, 6u, 0.3, 1.0);
  let main_1 = bolt_contribution(input.point_grid, center, 1u, phase, 6u, 0.3, 1.0);
  let main_2 = bolt_contribution(input.point_grid, center, 2u, phase, 6u, 0.3, 1.0);
  let fork_0 = bolt_contribution(input.point_grid, center, 3u, phase, 4u, 0.16, 0.58);
  let fork_1 = bolt_contribution(input.point_grid, center, 4u, phase, 4u, 0.16, 0.58);
  let cores = main_0.x + main_1.x + main_2.x + fork_0.x * 0.72 + fork_1.x * 0.72;
  let glows = main_0.y + main_1.y + main_2.y + fork_0.y * 0.65 + fork_1.y * 0.65;

  let authored = params.color;
  let core_color = mix(authored, vec3f(1.0), 0.78);
  let glow_color = mix(authored, vec3f(0.55, 0.78, 1.0), 0.25);
  let strength = mix(0.3, 1.0, clamp(params.intensity, 0.0, 1.0)) * params.opacity * params.transition * edge;
  let energy = clamp(cores * 1.35 + glows * 0.9, 0.0, 2.2);
  let color = (core_color * cores * 1.5 + glow_color * glows * 0.85) * strength;
  let alpha = clamp(energy * strength * (0.55 + 0.45 * turbulence), 0.0, 1.0);
  return vec4f(color, alpha);
}
