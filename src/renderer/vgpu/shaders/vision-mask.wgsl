struct Segment { a: vec2f, b: vec2f }

struct Params {
  target_size: vec2f,
  grid_to_target_offset: vec2f,
  target_to_grid_offset: vec2f,
  content_min: vec2f,
  content_max: vec2f,
  table_min: vec2f,
  table_max: vec2f,
  pixels_per_grid: f32,
  vision_radius: f32,
  segment_count: u32,
  marker_count: u32,
  sample_count: u32,
}

@group(0) @binding(0) var<storage, read> segments: array<Segment>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read> markers: array<vec2f>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vs_main(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vertex_index];
  var output: VertexOutput;
  output.position = vec4f(corner, 0.0, 1.0);
  output.uv = vec2f((corner.x + 1.0) * 0.5, 0.5 - corner.y * 0.5);
  return output;
}

fn cross2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }

fn segment_blocks(origin: vec2f, point: vec2f, segment: Segment) -> bool {
  let ray = point - origin;
  let wall = segment.b - segment.a;
  let denominator = cross2(ray, wall);
  if (abs(denominator) > 0.000001) {
    let delta = segment.a - origin;
    let ray_t = cross2(delta, wall) / denominator;
    let wall_t = cross2(delta, ray) / denominator;
    return ray_t > 0.000001 && ray_t < 0.999999 && wall_t >= -0.000001 && wall_t <= 1.000001;
  }
  if (abs(cross2(segment.a - origin, ray)) > 0.000001) { return false; }
  let ray_length_squared = dot(ray, ray);
  let start = dot(segment.a - origin, ray) / max(ray_length_squared, 0.000001);
  let end = dot(segment.b - origin, ray) / max(ray_length_squared, 0.000001);
  return max(min(start, end), 0.000001) < min(max(start, end), 0.999999);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  if (params.marker_count == 0u) { return vec4f(0.0); }
  let world = uv * params.target_size / params.pixels_per_grid + params.target_to_grid_offset;
  let pixel_grid = 1.0 / params.pixels_per_grid;
  let offsets = array<vec2f, 4>(
    vec2f(-0.25, -0.25),
    vec2f(0.25, 0.25),
    vec2f(0.25, -0.25),
    vec2f(-0.25, 0.25),
  );
  let sample_count = clamp(params.sample_count, 1u, 4u);
  var best_visibility = 0.0;
  for (var marker_index = 0u; marker_index < params.marker_count; marker_index++) {
    let origin = markers[marker_index];
    let vision_distance = distance(world, origin);
    if (vision_distance >= params.vision_radius) { continue; }
    var visible_samples = 0.0;
    for (var sample_index = 0u; sample_index < sample_count; sample_index++) {
      let sample_point = world + offsets[sample_index] * pixel_grid;
      var blocked = false;
      for (var index = 0u; index < params.segment_count; index++) {
        if (segment_blocks(origin, sample_point, segments[index])) {
          blocked = true;
          break;
        }
      }
      if (!blocked) { visible_samples += 1.0; }
    }
    let visibility = visible_samples / f32(sample_count);
    let falloff = 1.0 - smoothstep(params.vision_radius - 0.35, params.vision_radius, vision_distance);
    best_visibility = max(best_visibility, visibility * falloff);
  }
  return vec4f(best_visibility, best_visibility, best_visibility, 1.0);
}
