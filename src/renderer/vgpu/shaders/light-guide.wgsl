struct Params {
  target_size: vec2f,
  grid_to_target_offset: vec2f,
  target_to_grid_offset: vec2f,
  content_min: vec2f,
  content_max: vec2f,
  table_min: vec2f,
  table_max: vec2f,
  pixels_per_grid: f32,
  target_pixels_per_css_pixel: f32,
  position: vec2f,
  bright_distance: f32,
  dim_distance: f32,
  color: vec4f,
  energy: f32,
  selected: f32,
}

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vs_main(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let css_radius = 8.0 * params.target_pixels_per_css_pixel / max(params.pixels_per_grid, 0.000001);
  let ring_radius = max(params.bright_distance, params.dim_distance);
  let radius = select(css_radius, ring_radius + css_radius, params.selected > 0.5);
  let world = params.position + corners[vertex_index] * radius;
  let target_point = (world - params.target_to_grid_offset) * params.pixels_per_grid;
  let uv = target_point / params.target_size;
  var output: VertexOutput;
  output.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  output.uv = uv;
  return output;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let world = uv * params.target_size / params.pixels_per_grid + params.target_to_grid_offset;
  let distance_px = distance(world, params.position) * params.pixels_per_grid;
  let css = params.target_pixels_per_css_pixel;
  let bright_px = params.bright_distance * params.pixels_per_grid;
  let dim_px = params.dim_distance * params.pixels_per_grid;
  let bright_ring = 1.0 - smoothstep(1.0 * css, 2.0 * css, abs(distance_px - bright_px));
  let dim_ring = 1.0 - smoothstep(1.0 * css, 2.0 * css, abs(distance_px - dim_px));
  let outer = 1.0 - smoothstep(6.0 * css, 7.0 * css, distance_px);
  let core = 1.0 - smoothstep(2.0 * css, 3.0 * css, distance_px);
  let guide = select(0.0, max(bright_ring * 0.35, dim_ring * 0.55), params.selected > 0.5);
  let emitter = max(outer * mix(0.35, 1.0, params.energy), core);
  let rgb = mix(params.color.rgb, vec3f(1.0), core);
  return vec4f(rgb * max(guide, emitter), max(guide, emitter));
}
