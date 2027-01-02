import { procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Spider Webs: a procedural radial web of spokes and sagging rings clipped to a polygon,
// with broken sectors, subtle sway, and occasional dew highlights.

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
  coverage: f32,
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

fn web_hash(cell: vec2i, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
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

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0 || params.opacity <= 0.0) { discard; }
  let edge = smoothstep(0.0, 0.06, polygon_edge_distance(input.point_grid));
  if (edge <= 0.0) { discard; }
  let coverage = clamp(params.coverage, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let scale = max(params.pool_scale, 0.25);
  let phase = params.time * params.speed;
  let center = polygon_center();
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let rotation = seed_offset.x * 6.28318530718;

  // Gentle in-place sway keeps the web anchored to its polygon while silk trembles.
  let sway = vec2f(
    sin(phase + input.point_grid.y * 0.7 + seed_offset.y),
    cos(phase * 0.83 + input.point_grid.x * 0.65 + seed_offset.x),
  ) * (0.012 + 0.035 * turbulence);
  let woven = input.point_grid + sway;
  let delta = woven - center;
  let radius = length(delta);
  let angle = atan2(delta.y, delta.x) + rotation;
  let irregular_angle = angle
    + procedural_gradient_noise(delta * 0.35 + seed_offset, params.seed, 17u) * mix(0.01, 0.05, turbulence);
  let spoke_count = 10.0 + floor(coverage * 7.0);
  let spoke_coord = irregular_angle / 6.28318530718 * spoke_count;
  let spoke_index = i32(floor(spoke_coord + 0.5));
  let spoke_local = abs(fract(spoke_coord + 0.5) - 0.5);
  let sector_fraction = fract(spoke_coord);
  let sector_angle = 6.28318530718 / spoke_count;

  let sag = mix(0.02, 0.15, turbulence);
  let ring_scale = max(0.5, 1.0 - sag * sin(sector_fraction * 3.14159265));
  let ring_step = max(scale * 0.34, 0.2);
  let ring_radius = radius / ring_scale;
  let irregular_ring = ring_radius / ring_step
    + procedural_gradient_noise(vec2f(radius * 0.5, angle * 0.8) + seed_offset, params.seed, 43u) * mix(0.02, 0.16, turbulence);
  let ring_index = i32(floor(irregular_ring + 0.5));
  let ring_local = abs(fract(irregular_ring + 0.5) - 0.5);

  let spoke_threshold = 1.0 - clamp(coverage + 0.16, 0.0, 1.0);
  let spoke_present = select(0.0, 1.0, web_hash(vec2i(spoke_index, 0), 31u) >= spoke_threshold);
  let ring_threshold = 1.0 - coverage;
  let ring_present = select(0.0, 1.0, web_hash(vec2i(spoke_index, ring_index), 59u) >= ring_threshold);

  let strand_width = 0.024 + 0.012 * coverage;
  let spoke_distance = spoke_local * sector_angle * radius;
  let ring_distance = ring_local * ring_step * ring_scale;
  let spoke_core = exp(-(spoke_distance * spoke_distance) / (strand_width * strand_width)) * spoke_present;
  let ring_core = exp(-(ring_distance * ring_distance) / (strand_width * strand_width)) * ring_present;
  let spoke_glow = exp(-spoke_distance * 10.0) * 0.24 * spoke_present;
  let ring_glow = exp(-ring_distance * 10.0) * 0.24 * ring_present;

  let silk = max(spoke_core, ring_core) + min(spoke_core, ring_core) * 0.6;
  let glow = max(spoke_glow, ring_glow);
  let thread = clamp(silk + glow, 0.0, 1.6);

  // Small dew beads catch the light along a fraction of the silk crossings.
  let glint_seed = web_hash(vec2i(spoke_index, ring_index), 97u);
  let glint = smoothstep(0.82, 1.0, glint_seed)
    * (0.45 + 0.55 * sin(phase * 1.7 + glint_seed * 43.0))
    * smoothstep(0.25, 0.85, max(spoke_core, ring_core));
  let bead = max(glint, 0.0) * 0.7;

  let authored = params.color;
  let deep_shade = authored * 0.66;
  let silk_color = mix(deep_shade, authored, clamp(silk + glow * 0.5, 0.0, 1.0));
  let color = mix(silk_color, vec3f(1.0), clamp(bead * 0.85, 0.0, 1.0));
  let alpha = clamp((thread * 0.78 + bead * 0.5) * params.opacity * params.transition * edge, 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
