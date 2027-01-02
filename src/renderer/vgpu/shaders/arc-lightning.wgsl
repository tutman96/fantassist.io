import { procedural_hash_u32 } from "./procedural-noise.wgsl";

// Arc Lightning: an open-path barrier of jagged electric bolts and forks that runs
// along its authored polyline and restrikes on discrete ticks.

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
  path_length: f32,
  pool_scale: f32,
  speed: f32,
  turbulence: f32,
  transition: f32,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) path_distance: f32,
  @location(1) lateral: f32,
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
  output.path_distance = path_distance + path_offset * params.width * 0.5;
  output.lateral = lateral;
  return output;
}

fn arc_hash(bolt: u32, tick: u32, node: i32, channel: u32) -> f32 {
  let mixed = (bolt * 0x9e3779b9u)
    ^ (tick * 0x85ebca6bu)
    ^ (bitcast<u32>(node) * 0xc2b2ae35u)
    ^ params.seed
    ^ (channel * 0x27d4eb2du);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

fn bolt_tick(bolt: u32, phase: f32) -> u32 {
  return u32(max(floor(phase * 40.0 + f32(bolt) * 0.41), 0.0));
}

fn strike_decay(bolt: u32, phase: f32) -> f32 {
  let age = fract(phase * 40.0 + f32(bolt) * 0.41);
  return mix(0.3, 1.0, pow(1.0 - age, 1.45));
}

fn main_node_lateral(bolt: u32, tick: u32, node: i32, reach: f32) -> f32 {
  return (arc_hash(bolt, tick, node, 19u) * 2.0 - 1.0) * params.width * reach;
}

// A main bolt runs the full path as a piecewise-linear jagged lateral curve. Its segment
// vertices are re-randomized every restrike tick.
fn main_bolt(point: vec2f, bolt: u32, phase: f32, reach: f32) -> vec2f {
  let tick_value = bolt_tick(bolt, phase);
  let presence = arc_hash(bolt, tick_value, 0, 13u);
  let flicker = arc_hash(bolt, tick_value, 0, 17u);
  let flash = strike_decay(bolt, phase);
  let segment_length = max(params.pool_scale * 0.3, 0.35);
  let coord = point.x / segment_length;
  let node = i32(floor(coord));
  let local = fract(coord);
  let y_a = main_node_lateral(bolt, tick_value, node, reach);
  let y_b = main_node_lateral(bolt, tick_value, node + 1, reach);
  let offset = mix(y_a, y_b, local);
  let slope = (y_b - y_a) / segment_length;
  let distance = abs(point.y - offset) / sqrt(1.0 + slope * slope);
  let core_width = mix(0.032, 0.075, clamp(params.intensity, 0.0, 1.0)) * clamp(params.width / 1.6, 0.55, 1.8);
  let core = exp(-(distance * distance) / max(core_width * core_width, 0.00001));
  let glow = exp(-distance * 4.8) * 0.34 + exp(-distance * 10.5) * 0.16;
  let strength = mix(0.42, 1.0, presence) * mix(0.7, 1.0, flicker) * flash;
  return vec2f(core, glow) * strength;
}

fn segment_distance(point: vec2f, start: vec2f, end: vec2f) -> f32 {
  let delta = end - start;
  let amount = clamp(dot(point - start, delta) / max(dot(delta, delta), 0.000001), 0.0, 1.0);
  return length(point - (start + delta * amount));
}

fn jagged_segment_distance(point: vec2f, start: vec2f, end: vec2f, segments: u32, jag: f32, bolt: u32, tick: u32) -> f32 {
  let delta = end - start;
  let length_sq = max(dot(delta, delta), 0.000001);
  let normal = vec2f(-delta.y, delta.x) / sqrt(length_sq);
  var closest = 1e20;
  var previous = start;
  for (var index = 1u; index <= segments; index++) {
    let amount = f32(index) / f32(segments);
    let jitter = (arc_hash(bolt, tick, i32(index), 71u) * 2.0 - 1.0) * jag;
    let envelope = sin(amount * 3.14159265);
    let point_here = mix(start, end, amount) + normal * jitter * envelope;
    closest = min(closest, segment_distance(point, previous, point_here));
    previous = point_here;
  }
  return closest;
}

fn fork_bolt(point: vec2f, fork: u32, phase: f32) -> vec2f {
  let bolt = 2u + fork;
  let tick_value = bolt_tick(bolt, phase);
  let anchor_u = mix(0.1, 0.9, arc_hash(bolt, tick_value, 0, 31u)) * params.path_length;
  let source = fork % 2u;
  let source_tick = bolt_tick(source, phase);
  let reach = mix(0.2, 0.34, params.turbulence);
  let source_lateral = main_node_lateral(source, source_tick, i32(floor(anchor_u / max(params.pool_scale * 0.3, 0.35))), reach);
  let side = select(-1.0, 1.0, arc_hash(bolt, tick_value, 0, 37u) > 0.5);
  let start = vec2f(anchor_u, source_lateral);
  let end = vec2f(
    clamp(anchor_u + (arc_hash(bolt, tick_value, 0, 41u) - 0.5) * params.width * 2.1, 0.0, params.path_length),
    side * params.width * mix(0.32, 0.47, arc_hash(bolt, tick_value, 0, 43u)),
  );
  let jag = mix(0.05, 0.16, clamp(params.turbulence, 0.0, 1.0)) * params.width;
  let distance = jagged_segment_distance(point, start, end, 3u, jag, bolt, tick_value);
  let core_width = mix(0.026, 0.052, clamp(params.intensity, 0.0, 1.0)) * clamp(params.width / 1.6, 0.55, 1.8);
  let core = exp(-(distance * distance) / max(core_width * core_width, 0.00001));
  let glow = exp(-distance * 6.0) * 0.25 + exp(-distance * 12.0) * 0.11;
  let presence = arc_hash(bolt, tick_value, 0, 47u);
  let flicker = arc_hash(bolt, tick_value, 0, 53u);
  let strength = mix(0.32, 0.86, presence) * mix(0.65, 1.0, flicker) * strike_decay(bolt, phase);
  return vec2f(core, glow) * strength;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0 || params.opacity <= 0.0 || params.intensity <= 0.0) { discard; }
  let edge = 1.0 - smoothstep(0.86, 1.0, abs(input.lateral));
  if (edge <= 0.0) { discard; }
  let phase = params.time * params.speed;
  let lateral = input.lateral * params.width * 0.5;
  let point = vec2f(input.path_distance, lateral);

  let main_a = main_bolt(point, 0u, phase, mix(0.2, 0.36, params.turbulence));
  let main_b = main_bolt(point, 1u, phase, mix(0.16, 0.3, params.turbulence));
  let fork_a = fork_bolt(point, 0u, phase);
  let fork_b = fork_bolt(point, 1u, phase);
  let fork_c = fork_bolt(point, 2u, phase);
  let cores = main_a.x + main_b.x * 0.78 + fork_a.x * 0.72 + fork_b.x * 0.72 + fork_c.x * 0.72;
  let glows = main_a.y + main_b.y * 0.78 + fork_a.y * 0.65 + fork_b.y * 0.65 + fork_c.y * 0.65;

  // A faint electric field along the center ties the restriking bolts into one barrier.
  let aura_phase = 0.5 + 0.5 * sin(input.path_distance * 0.7 - phase * 2.4 + f32(params.seed & 255u));
  let aura_width = max(params.width * 0.16, 0.06);
  let aura = exp(-(lateral * lateral) / (aura_width * aura_width)) * 0.055 * (0.55 + 0.45 * aura_phase);

  let authored = params.color;
  let core_color = mix(authored, vec3f(1.0), 0.78);
  let glow_color = mix(authored, vec3f(0.55, 0.78, 1.0), 0.25);
  let strength = mix(0.3, 1.0, clamp(params.intensity, 0.0, 1.0)) * params.opacity * params.transition * edge;
  let color = (core_color * cores * 1.45 + glow_color * (glows * 0.9 + aura)) * strength;
  let alpha = clamp((cores * 1.35 + glows * 0.85 + aura) * strength, 0.0, 1.0);
  return vec4f(color, alpha);
}
