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
  let delta_px = (world - params.position) * params.pixels_per_grid;
  let distance_px = length(delta_px);
  let css = params.target_pixels_per_css_pixel;
  let bright_px = params.bright_distance * params.pixels_per_grid;
  let dim_px = params.dim_distance * params.pixels_per_grid;
  let bright_ring = 1.0 - smoothstep(1.0 * css, 2.0 * css, abs(distance_px - bright_px));
  let dim_ring = 1.0 - smoothstep(1.0 * css, 2.0 * css, abs(distance_px - dim_px));
  let ring_alpha = select(0.0, max(bright_ring * 0.35, dim_ring * 0.55), params.selected > 0.5);
  let ring_rgb = params.color.rgb * ring_alpha;

  // Lights use a dark-outlined diamond to stay visually distinct from circular player markers.
  let diamond_distance = abs(delta_px.x) + abs(delta_px.y);
  let diamond_outer = 1.0 - smoothstep(6.5 * css, 7.5 * css, diamond_distance);
  let diamond_fill = 1.0 - smoothstep(4.6 * css, 5.6 * css, diamond_distance);
  let diamond_core = 1.0 - smoothstep(1.4 * css, 2.2 * css, diamond_distance);
  let outline_alpha = diamond_outer * 0.88;
  let fill_alpha = diamond_fill * mix(0.55, 1.0, params.energy);
  let fill_rgb = mix(params.color.rgb, vec3f(1.0), diamond_core);
  let marker_rgb = fill_rgb * fill_alpha;
  let marker_alpha = fill_alpha + outline_alpha * (1.0 - fill_alpha);
  return vec4f(
    marker_rgb + ring_rgb * (1.0 - marker_alpha),
    marker_alpha + ring_alpha * (1.0 - marker_alpha)
  );
}
