import { procedural_hash_u32 } from "./procedural-noise.wgsl";

// RGB Shift: a background-sampling chromatic glitch effect that tears and separates
// the red and blue channels of the underlying map in abrupt scanline bands and blocks.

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

fn glitch_hash(cell: vec2i, seed: u32, tick: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ (tick * 0xc2b2ae35u)
    ^ seed
    ^ (channel * 0x27d4eb2du);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0 || params.opacity <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let intensity = clamp(params.intensity, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let tick = u32(max(floor(phase * 16.0), 0.0));
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;

  let edge_distance = polygon_edge_distance(input.point_grid);
  let edge_fade = smoothstep(0.0, 0.14, edge_distance);
  let layer_point = input.point_grid + seed_offset * 0.35;
  let band_height = max(0.2, scale * 0.24);
  let band_width = max(0.8, scale * 1.3);
  let row = i32(floor(layer_point.y / band_height));
  let column = i32(floor(layer_point.x / band_width));

  // Every glitch tick jumps horizontal scanline bands and vertical columns independently,
  // splitting into rectangular chunks so channel separation flips between both axes.
  let row_energy_seed = glitch_hash(vec2i(0, row), params.seed, tick, 11u);
  let row_tear_seed = glitch_hash(vec2i(0, row), params.seed, tick, 23u);
  let row_direction_seed = glitch_hash(vec2i(0, row), params.seed, tick, 31u);
  let column_energy_seed = glitch_hash(vec2i(column, 0), params.seed, tick, 83u);
  let column_tear_seed = glitch_hash(vec2i(column, 0), params.seed, tick, 97u);
  let column_direction_seed = glitch_hash(vec2i(column, 0), params.seed, tick, 101u);
  let block_energy_seed = glitch_hash(vec2i(column, row), params.seed, tick, 43u);
  let block_tear_seed = glitch_hash(vec2i(column, row), params.seed, tick, 59u);
  let block_tilt_seed = glitch_hash(vec2i(column, row), params.seed, tick, 71u);

  let row_energy = mix(0.28, 1.0, smoothstep(0.22, 0.86, row_energy_seed));
  let column_energy = mix(0.28, 1.0, smoothstep(0.22, 0.86, column_energy_seed));
  let block_energy = mix(0.35, 1.0, smoothstep(0.18, 0.82, block_energy_seed));
  let vertical_mode = column_energy_seed > mix(0.82, 0.58, turbulence);

  let horizontal_sign = select(-1.0, 1.0, row_direction_seed > 0.5);
  let vertical_sign = select(-1.0, 1.0, column_direction_seed > 0.5);
  let tilt = (block_tilt_seed - 0.5) * 1.5 * turbulence;
  let horizontal_direction = vec2f(horizontal_sign * (1.0 - 0.3 * turbulence), tilt);
  let vertical_direction = vec2f(tilt, vertical_sign * (1.0 - 0.3 * turbulence));
  let direction = select(horizontal_direction, vertical_direction, vertical_mode);
  let direction_unit = direction / max(length(direction), 0.0001);
  let band_energy = select(row_energy, column_energy, vertical_mode);
  let amplitude = intensity * mix(0.1, 0.56, turbulence) * band_energy * block_energy * edge_fade;
  let channel_offset = direction_unit * amplitude;

  // A minority of high-energy bands also tear sideways (horizontal rows or vertical columns),
  // like corrupted video blocks.
  let tear_band_h = select(0.0, 1.0, row_tear_seed > 0.62 && row_energy_seed > 0.45);
  let tear_band_v = select(0.0, 1.0, column_tear_seed > 0.62 && column_energy_seed > 0.45);
  let tear_block = select(0.0, 1.0, block_tear_seed > 0.34);
  let tear_magnitude = (block_tear_seed * 2.0 - 1.0) * mix(0.0, 0.9, turbulence) * intensity * tear_block * edge_fade;
  let tear_x = select(tear_magnitude * tear_band_h, 0.0, vertical_mode);
  let tear_y = select(0.0, tear_magnitude * tear_band_v, vertical_mode);
  let tear = vec2f(tear_x, tear_y);

  let pixel_position = (input.point_grid + tear) * params.pixels_per_grid + params.grid_to_target_offset;
  let pixel_offset = channel_offset * params.pixels_per_grid;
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
