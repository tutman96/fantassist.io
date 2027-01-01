import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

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

fn rgb_to_hsv(color: vec3f) -> vec3f {
  let maximum = max(max(color.r, color.g), color.b);
  let minimum = min(min(color.r, color.g), color.b);
  let delta = maximum - minimum;
  var hue = 0.0;
  if (delta > 0.0001) {
    if (maximum == color.r) {
      hue = (color.g - color.b) / delta;
    } else if (maximum == color.g) {
      hue = (color.b - color.r) / delta + 2.0;
    } else {
      hue = (color.r - color.g) / delta + 4.0;
    }
    hue = fract(hue / 6.0);
  }
  return vec3f(hue, select(0.0, delta / max(maximum, 0.0001), maximum > 0.0001), maximum);
}

fn hsv_to_rgb(color: vec3f) -> vec3f {
  let channels = clamp(abs(fract(color.xxx + vec3f(0.0, 0.6666667, 0.3333333)) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
  return color.z * mix(vec3f(1.0), channels, color.y);
}

fn acid_hash(cell: vec2i, seed: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

// One surface bubble per jittered cell. Returns (body, rim, glint) before coverage masking.
fn acid_bubble(point: vec2f, seed: u32, time: f32) -> vec3f {
  let cell = vec2i(floor(point));
  let local = fract(point);
  let bubble_active = acid_hash(cell, seed, 301u);
  if (bubble_active < 0.28) { return vec3f(0.0); }
  let center = vec2f(
    0.3 + 0.4 * acid_hash(cell, seed, 303u),
    0.3 + 0.4 * acid_hash(cell, seed, 305u),
  );
  let max_radius = 0.09 + 0.15 * acid_hash(cell, seed, 307u);
  let rate = 0.4 + 0.65 * acid_hash(cell, seed, 311u);
  let start = acid_hash(cell, seed, 313u);
  let cycle = fract(time * rate * (0.55 + params.speed * 0.9) + start);
  let growth = sin(3.14159265 * cycle);
  let radius = max(0.035, max_radius * (0.38 + 0.62 * growth));
  let presence = smoothstep(0.0, 0.14, cycle) * (1.0 - smoothstep(0.84, 0.97, cycle));
  let delta = local - center;
  let distance = length(delta);
  let body = (1.0 - smoothstep(radius - 0.035, radius + 0.012, distance)) * presence;
  let rim = smoothstep(radius - 0.055, radius - 0.015, distance)
    * (1.0 - smoothstep(radius, radius + 0.02, distance))
    * presence;
  let glint_offset = (delta - vec2f(-radius * 0.34, -radius * 0.34)) / max(radius, 0.03);
  let glint = exp(-16.0 * dot(glint_offset, glint_offset)) * presence * body;
  return vec3f(body, rim, glint);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.coverage <= 0.0 || params.transition <= 0.0) { discard; }
  let coverage = clamp(params.coverage, 0.0, 1.0);
  let scale = max(params.pool_scale, 0.05);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let seed_angle = f32(procedural_hash_u32(params.seed)) / 4294967295.0 * 6.28318530718;
  let phase = params.time * params.speed;
  let drift = vec2f(cos(seed_angle), sin(seed_angle)) * phase / scale;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.62 - drift * 0.45;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base - drift + warp * mix(0.18, 0.58, turbulence);

  // Viscous acid surface: slow broad swirls plus sharp caustic veins.
  let broad = procedural_fbm3(warped * 0.72 + vec2f(0.0, phase * 0.12), params.seed, 79u);
  let swirl = procedural_gradient_noise(warped * 1.85 + vec2f(3.7, -phase * 0.34), params.seed, 101u);
  let vein_domain = warped * 2.75 + vec2f(13.1, 5.3) - vec2f(0.0, phase * 0.5) + vec2f(swirl, -swirl) * turbulence * 0.35;
  let veins = procedural_gradient_noise(vein_domain, params.seed, 149u);
  let field = clamp(0.5 + 0.5 * (broad * 0.82 + swirl * 0.34 + veins * 0.22), 0.0, 1.0);
  let threshold = mix(0.9, 0.34, coverage);
  let surface = smoothstep(threshold - 0.16, threshold + 0.12, field);

  let bubble_point = warped * 2.35 + vec2f(5.7, 11.3) - vec2f(0.0, phase * 0.75) - drift * 0.35;
  let bubble = acid_bubble(bubble_point, params.seed, params.time);
  let bubble_alpha = bubble.x * 0.55 + bubble.y * 0.9 + bubble.z * 1.1;

  let edge_distance = polygon_edge_distance(input.point_grid);
  let edge_width = clamp(scale * 0.28, 0.18, 1.05);
  let edge = smoothstep(0.0, edge_width, edge_distance);
  let surface_rim = smoothstep(0.0, 0.22, edge_distance) * (1.0 - smoothstep(0.22, 0.55, edge_distance));
  let density = clamp(surface + bubble_alpha * surface, 0.0, 1.0);
  let alpha = clamp(params.opacity * params.transition * density * edge, 0.0, 1.0);

  let color_phase = clamp(field * 0.62 + veins * 0.22 + swirl * 0.16 + bubble.x * 0.12, 0.0, 1.0);
  let authored_hsv = rgb_to_hsv(params.color);
  var acid_color = hsv_to_rgb(vec3f(
    fract(authored_hsv.x + mix(-0.055, 0.07, color_phase)),
    clamp(authored_hsv.y * mix(1.06, 0.82, color_phase), 0.0, 1.0),
    clamp(authored_hsv.z * mix(0.5, 1.34, color_phase), 0.0, 1.0),
  ));
  acid_color = mix(acid_color, min(acid_color * 1.45 + vec3f(0.05), vec3f(1.0)), clamp(bubble.x * 0.65 + bubble.y * 0.5, 0.0, 1.0));
  acid_color = min(acid_color + vec3f(0.88, 0.96, 0.72) * bubble.z * 0.55 + acid_color * surface_rim * 0.35, vec3f(1.0));
  return vec4f(acid_color * alpha, alpha);
}
