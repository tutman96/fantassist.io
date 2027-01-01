import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32, procedural_value_noise } from "./procedural-noise.wgsl";

// Ice Field: a fixed top-down frozen surface with Voronoi fracture plates, rime-filled
// cracks, trapped bubbles, depth veins, frost cover, and sparse twinkling glints.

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
  frost: f32,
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

fn ice_hash_cell(cell: vec2i, seed: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

fn ice_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn ice_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

// Returns (distance to the nearest fracture boundary, hash of the owning plate).
fn ice_plate(point: vec2f, seed: u32) -> vec2f {
  let cell = vec2i(floor(point));
  let local = fract(point);
  var nearest = 8.0;
  var second = 8.0;
  var plate_hash = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2i(x, y);
      let jitter = vec2f(
        ice_hash_cell(cell + offset, seed, 401u),
        ice_hash_cell(cell + offset, seed, 409u),
      );
      let delta = vec2f(offset) + jitter - local;
      let distance = dot(delta, delta);
      if (distance < nearest) {
        second = nearest;
        nearest = distance;
        plate_hash = ice_hash_cell(cell + offset, seed, 419u);
      } else if (distance < second) {
        second = distance;
      }
    }
  }
  return vec2f(sqrt(second) - sqrt(nearest), plate_hash);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let frost = clamp(params.frost, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.52;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base + warp * mix(0.05, 0.22, turbulence);

  // The ice stays anchored to the polygon; subtle in-place churn moves the internal shimmer.
  let churn = procedural_curl2(warped * 0.82 + vec2f(3.7, 8.1), phase * 0.35, params.seed);
  let churn_fine = procedural_curl2(warped * 1.9 + vec2f(18.4, 6.3), phase * 0.48 + 7.0, params.seed ^ 0x51ed270bu);
  let domain = warped + churn * mix(0.015, 0.07, turbulence) + churn_fine * mix(0.008, 0.028, turbulence);

  // Fracture networks: bold primary plates and fine stress hairlines.
  let primary = ice_plate(domain * 0.94 + vec2f(1.7, 5.3), params.seed);
  let secondary = ice_plate(domain * 2.35 + vec2f(8.2, 2.6), params.seed ^ 0x9e3779b9u);
  let crack_activity = ice_fbm01(domain * 0.58 + vec2f(4.1, 9.4), params.seed, 79u);
  let crack_width = 0.014 + 0.03 * ice_grad01(domain * 1.2 + vec2f(41.0, 12.0), params.seed, 83u);
  let crack = 1.0 - smoothstep(0.0, crack_width, primary.x);
  let crack_soft = 1.0 - smoothstep(0.0, 0.17, primary.x);
  let hairline = (1.0 - smoothstep(0.0, 0.018 + 0.014 * crack_activity, secondary.x))
    * smoothstep(0.25, 0.82, crack_activity) * 0.72;

  // Frozen depth layers, trapped bubbles, and drifting shimmer veins.
  let depth_field = ice_fbm01(domain * 0.42 + vec2f(2.9, 6.2), params.seed, 101u);
  let depth_fine = ice_grad01(domain * 1.15 + vec2f(11.0, 20.0), params.seed, 131u);
  let trapped = procedural_value_noise(domain * 4.8 + vec2f(5.0, 17.0), params.seed, 137u);
  let bubble_field = ice_grad01(domain * 2.3 + vec2f(13.0, 3.5), params.seed, 149u);
  let bubbles = smoothstep(0.78, 0.93, trapped) * smoothstep(0.38, 0.78, bubble_field);
  let shimmer_field = ice_fbm01(domain * 1.18 + churn * 0.55 + vec2f(phase * 0.18, -phase * 0.12), params.seed, 151u);
  let caustic = smoothstep(0.5, 0.86, shimmer_field) * smoothstep(0.26, 0.78, depth_fine);

  let authored = params.color;
  let deep = authored * vec3f(0.14, 0.22, 0.32) + vec3f(0.002, 0.006, 0.014);
  let body = authored * mix(vec3f(0.34, 0.44, 0.54), vec3f(0.72, 0.83, 0.92), depth_field * 0.65 + depth_fine * 0.35);
  var ice_color = mix(deep, body, 0.28 + 0.58 * depth_field);
  ice_color *= mix(0.82, 1.14, primary.y);
  let highlight_color = mix(authored, vec3f(1.0), 0.62);
  ice_color += highlight_color * caustic * 0.24;
  ice_color += highlight_color * bubbles * (0.14 + 0.12 * depth_fine);

  // Frosted cracks and rime-filled seams.
  ice_color = mix(ice_color, highlight_color, crack * 0.92);
  ice_color += highlight_color * crack_soft * 0.1;
  ice_color += highlight_color * hairline * (0.22 + 0.62 * frost);

  // Rime and snow cover driven by the frost control.
  let frost_noise = ice_fbm01(domain * 0.82 + vec2f(7.1, 4.6), params.seed, 163u);
  let rime_noise = ice_fbm01(domain * 2.2 + vec2f(3.4, 8.7), params.seed, 173u);
  let frost_threshold = mix(0.84, 0.24, frost);
  let frost_mask = smoothstep(frost_threshold - 0.14, frost_threshold + 0.14, frost_noise);
  let rime_on_cracks = (1.0 - smoothstep(0.0, 0.2, primary.x))
    * smoothstep(0.36, 0.72, rime_noise) * (0.3 + 0.7 * frost);
  let frost_color = mix(authored, vec3f(1.0), 0.8);
  let frost_veil = clamp(frost_mask * (0.6 + 0.3 * rime_noise) + rime_on_cracks * 0.72, 0.0, 1.0);
  ice_color = mix(ice_color, frost_color, frost_veil * 0.78);

  // Sparse twinkling glints embedded in the surface.
  let glint_grid = domain * 7.0 + vec2f(1.3, 4.9);
  let glint_cell = vec2i(floor(glint_grid));
  let glint_local = fract(glint_grid);
  let glint_presence = ice_hash_cell(glint_cell, params.seed, 181u);
  let glint_center = vec2f(0.25, 0.25) + 0.5 * vec2f(
    ice_hash_cell(glint_cell, params.seed, 183u),
    ice_hash_cell(glint_cell, params.seed, 185u),
  );
  let glint_delta = (glint_local - glint_center) / 0.14;
  let glint_twinkle = pow(max(0.0, sin(
    fract(ice_hash_cell(glint_cell, params.seed, 191u) + params.time * params.speed * (0.65 + 0.6 * ice_hash_cell(glint_cell, params.seed, 193u))) * 6.2831853
  )), 8.0);
  let glint = exp(-dot(glint_delta, glint_delta) * 5.0) * step(0.58, glint_presence) * glint_twinkle * (0.35 + 0.65 * glint_presence);
  ice_color += mix(vec3f(1.0), authored, 0.25) * glint * 0.95;

  // Fixed wavy shoreline with a frosted crystalline rim.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.3, 0.18, 1.15);
  let shore_inset = shore_width * 0.34;
  let shore_noise = ice_fbm01(warped * 0.55 + vec2f(3.2, 7.9), params.seed, 229u) * 0.78
    + ice_grad01(warped * 1.3 + vec2f(11.2, 2.6), params.seed, 233u) * 0.22 - 0.5;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.55, 1.25, turbulence);
  let ice_mask = smoothstep(0.0, shore_width * 0.34, shore_boundary);
  let rim_band = smoothstep(-0.02, 0.12, shore_boundary) * (1.0 - smoothstep(0.12, 0.44, shore_boundary));
  let rim_color = mix(authored, vec3f(1.0), 0.5 + 0.22 * frost);
  ice_color = mix(ice_color, rim_color, rim_band * mix(0.32, 0.74, frost));
  let rim_sparkle = rim_band * smoothstep(0.56, 0.9, ice_fbm01(warped * 3.8 + vec2f(6.5, 2.2), params.seed, 241u));
  ice_color += mix(vec3f(1.0), authored, 0.2) * rim_sparkle * 0.18;
  ice_color = min(ice_color, vec3f(1.0));

  let alpha = clamp(params.opacity * params.transition * ice_mask, 0.0, 1.0);
  return vec4f(ice_color * alpha, alpha);
}
