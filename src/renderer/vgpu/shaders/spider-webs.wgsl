import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Spider Webs: tattered cobweb clusters anchored to polygon corners and edges, with
// ragged fans, broken sectors, wispy fibers, and translucent webbing fading inward.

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

fn wrap_angle(angle: f32) -> f32 {
  return angle - floor(angle / 6.28318530718) * 6.28318530718;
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
  let coverage = clamp(params.coverage, 0.0, 1.0);
  if (coverage <= 0.0) { discard; }
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let scale = max(params.pool_scale, 0.25);
  let phase = params.time * params.speed;
  let center = polygon_center();
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 17.0;

  // Gentle in-place sway keeps cobwebs anchored to their corners while fibers tremble.
  let sway = vec2f(
    sin(phase + input.point_grid.y * 0.7 + seed_offset.y),
    cos(phase * 0.83 + input.point_grid.x * 0.65 + seed_offset.x),
  ) * (0.012 + 0.032 * turbulence);
  let woven = input.point_grid + sway;

  let vertex_count = max(params.polygon_vertex_count, 1u);
  // Only the highest-priority one to three corners grow cobwebs, so polygons with many
  // vertices do not sprout a web from every point.
  let max_anchors = u32(clamp(floor(coverage * 3.0 + 0.5), 1.0, 3.0));
  let sag = mix(0.04, 0.22, turbulence);
  let strand_width = 0.022 + 0.015 * coverage;
  var line_energy = 0.0;
  var fiber_energy = 0.0;
  var sheet_energy = 0.0;

  for (var index = 0u; index < vertex_count; index++) {
    let previous = polygon_vertices[(index + vertex_count - 1u) % vertex_count];
    let vertex = polygon_vertices[index];
    let next = polygon_vertices[(index + 1u) % vertex_count];
    let delta = woven - vertex;
    let radius = length(delta);
    if (radius < 0.0001) { continue; }
    let angle = atan2(delta.y, delta.x);

    // Determine the interior wedge at this corner using the polygon center.
    let angle_prev = atan2(previous.y - vertex.y, previous.x - vertex.x);
    let angle_next = atan2(next.y - vertex.y, next.x - vertex.x);
    let angle_center = atan2(center.y - vertex.y, center.x - vertex.x);
    let ccw_span = wrap_angle(angle_next - angle_prev);
    let center_ccw = wrap_angle(angle_center - angle_prev);
    var wedge_start = angle_prev;
    var wedge_span = ccw_span;
    if (center_ccw > ccw_span) {
      wedge_start = angle_next;
      wedge_span = wrap_angle(angle_prev - angle_next);
    }
    let wedge_angle = wrap_angle(angle - wedge_start);
    if (wedge_span <= 0.001 || wedge_angle > wedge_span) { continue; }
    let across = wedge_angle / wedge_span;

    let vertex_cell = vec2i(i32(index), 0);
    let vertex_hash = web_hash(vertex_cell, 7u);
    var vertex_rank = 0u;
    for (var other = 0u; other < vertex_count; other++) {
      if (other == index) { continue; }
      let other_hash = web_hash(vec2i(i32(other), 0), 7u);
      if (other_hash < vertex_hash || (other_hash == vertex_hash && other < index)) {
        vertex_rank += 1u;
      }
    }
    if (vertex_rank >= max_anchors) { continue; }

    let vertex_reach_hash = web_hash(vertex_cell, 11u);
    let vertex_reach = scale * mix(1.15, 2.45, coverage) * mix(0.72, 1.28, vertex_reach_hash);
    let angular_noise = procedural_gradient_noise(
      vec2f(across * 2.4 + vertex_hash * 11.0, radius * 0.28 + phase * 0.08),
      params.seed,
      19u + u32(index) * 7u,
    );
    let reach_warp = clamp(0.5 + 0.78 * angular_noise, 0.0, 1.0);
    let reach = vertex_reach * mix(0.58, 1.15, reach_warp);
    let reach_mask = 1.0 - smoothstep(reach * 0.78, reach * 1.02, radius);
    if (reach_mask <= 0.0) { continue; }

    let patch_noise = procedural_gradient_noise(
      vec2f(across * 4.2 + vertex_hash * 17.0, radius * 0.5 + f32(index) * 2.3),
      params.seed,
      43u + u32(index) * 11u,
    );
    let torn = smoothstep(0.28, 0.62, clamp(0.5 + 0.75 * patch_noise, 0.0, 1.0));
    let organic = reach_mask * mix(0.35, 1.0, torn);

    let spoke_count = 4.0 + floor(coverage * 4.0);
    let spoke_coord = across * spoke_count + vertex_hash * 9.0 + angular_noise * mix(0.05, 0.28, turbulence);
    let spoke_index = i32(floor(spoke_coord + 0.5));
    let spoke_local = abs(fract(spoke_coord + 0.5) - 0.5);
    let sector_fraction = fract(spoke_coord);
    let spoke_angle = wedge_span / spoke_count;

    let spoke_threshold = 1.0 - clamp(coverage + 0.12, 0.0, 1.0);
    let spoke_present = select(0.0, 1.0, web_hash(vec2i(i32(index) * 97 + spoke_index, 0), 31u) >= spoke_threshold);
    let ring_threshold = 1.0 - coverage;
    let ring_scale = max(0.45, 1.0 - sag * sin(sector_fraction * 3.14159265));
    let ring_step = max(scale * 0.34, 0.22);
    let ring_coord = radius / (ring_step * ring_scale)
      + procedural_gradient_noise(
          vec2f(radius * 0.45 + vertex_hash * 5.0, across * 3.5 + f32(index)),
          params.seed,
          61u + u32(index) * 13u,
        ) * mix(0.04, 0.32, turbulence);
    let ring_index = i32(floor(ring_coord + 0.5));
    let ring_local = abs(fract(ring_coord + 0.5) - 0.5);
    let ring_distance = ring_local * ring_step * ring_scale;
    let ring_present = select(0.0, 1.0, web_hash(vec2i(i32(index) * 131 + spoke_index, ring_index), 59u) >= ring_threshold);

    // Rings thin out toward the ragged outer fringe and are sometimes torn away.
    let outer_fade = 1.0 - smoothstep(reach * 0.55, reach * 1.02, radius);
    let spoke_distance = spoke_local * spoke_angle * radius;
    let spoke_core = exp(-(spoke_distance * spoke_distance) / (strand_width * strand_width)) * spoke_present;
    let ring_core = exp(-(ring_distance * ring_distance) / (strand_width * strand_width)) * ring_present * mix(0.35, 1.0, outer_fade);
    let spoke_glow = exp(-spoke_distance * 9.0) * 0.24 * spoke_present;
    let ring_glow = exp(-ring_distance * 9.0) * 0.24 * ring_present * mix(0.3, 1.0, outer_fade);
    line_energy += (max(spoke_core, ring_core) + min(spoke_core, ring_core) * 0.65 + max(spoke_glow, ring_glow)) * organic;

    // Wispy secondary fibers and translucent torn webbing concentrate near the anchor.
    let fiber_domain = vec2f(
      across * spoke_count * 1.65 + vertex_hash * 13.0,
      radius * 0.52 - phase * 0.06 + f32(index) * 1.9,
    );
    let fiber_field = procedural_fbm3(fiber_domain, params.seed, 79u + u32(index) * 5u);
    let fiber = pow(clamp(1.0 - abs(fiber_field) * 3.1, 0.0, 1.0), 2.2);
    let sheet_field = clamp(0.5 + 0.85 * procedural_fbm3(fiber_domain * 0.85 + vec2f(4.7, 2.3), params.seed, 101u + u32(index) * 3u), 0.0, 1.0);
    let sheet = smoothstep(0.54, 0.9, sheet_field) * mix(0.15, 0.5, coverage);
    let anchor_fade = 1.0 - smoothstep(reach * 0.35, reach * 0.98, radius);
    fiber_energy += fiber * organic * (0.32 + 0.68 * anchor_fade) * 0.65;
    sheet_energy += sheet * organic * (0.25 + 0.75 * anchor_fade) * 0.42;
  }

  let authored = params.color;
  let deep_shade = authored * 0.62;
  let thread = clamp(line_energy + fiber_energy, 0.0, 1.8);
  let web = clamp(thread * 0.82 + sheet_energy, 0.0, 1.6);
  if (web <= 0.001) { discard; }
  let silk_color = mix(deep_shade, authored, clamp(thread * 0.9 + sheet_energy * 0.6, 0.0, 1.0));
  let color = mix(silk_color, min(authored * 1.25 + vec3f(0.08), vec3f(1.0)), clamp(thread * 0.35, 0.0, 0.65));
  let alpha = clamp(web * params.opacity * params.transition, 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
