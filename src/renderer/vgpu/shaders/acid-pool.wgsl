import { procedural_curl2 } from "./curl-noise-2d.wgsl";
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
  bubbles: f32,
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

// One surface bubble per jittered cell. Returns (body, rim, glint, contact shadow) before coverage masking.
fn acid_bubble(point: vec2f, seed: u32, time: f32, channel: u32) -> vec4f {
  if (params.bubbles <= 0.0) { return vec4f(0.0); }
  let cell = vec2i(floor(point));
  let local = fract(point);
  let bubble_active = acid_hash(cell, seed, channel + 301u);
  let spawn_threshold = mix(0.95, 0.12, clamp(params.bubbles, 0.0, 1.0));
  if (bubble_active < spawn_threshold) { return vec4f(0.0); }
  let center = vec2f(
    0.29 + 0.42 * acid_hash(cell, seed, channel + 303u),
    0.29 + 0.42 * acid_hash(cell, seed, channel + 305u),
  );
  let max_radius = 0.11 + 0.19 * acid_hash(cell, seed, channel + 307u);
  let rate = 0.38 + 0.62 * acid_hash(cell, seed, channel + 311u);
  let start = acid_hash(cell, seed, channel + 313u);
  let cycle = fract(time * rate * (0.55 + params.speed * 0.9) + start);
  // Grow steadily to full size, then pop instead of shrinking back down.
  let grow = 1.0 - pow(1.0 - clamp(cycle / 0.68, 0.0, 1.0), 2.2);
  let radius = max(0.04, max_radius * (0.18 + 0.82 * grow));
  let presence = smoothstep(0.0, 0.12, cycle) * (1.0 - smoothstep(0.82, 0.845, cycle));
  let delta = local - center;
  let distance = length(delta);
  let body = (1.0 - smoothstep(radius - 0.03, radius + 0.01, distance)) * presence;
  let rim = smoothstep(radius - 0.06, radius - 0.02, distance)
    * (1.0 - smoothstep(radius, radius + 0.015, distance))
    * presence;
  // A large glossy highlight on the upper-left lip and a subtle lower-right caustic crescent.
  let glint_delta = (delta - vec2f(-radius * 0.32, -radius * 0.34)) / max(radius * 0.32, 0.015);
  let glint = exp(-3.6 * dot(glint_delta, glint_delta)) * body;
  let crescent_delta = (delta - vec2f(radius * 0.26, radius * 0.3)) / max(radius * 0.3, 0.015);
  let crescent = exp(-4.5 * dot(crescent_delta, crescent_delta)) * body;
  let shadow_delta = (delta - vec2f(radius * 0.2, radius * 0.26)) / max(radius * 0.95, 0.02);
  let shadow = exp(-2.2 * dot(shadow_delta, shadow_delta)) * presence;
  // Bursting bubble: an expanding ring flashes outward where the bubble popped.
  let pop_phase = clamp((cycle - 0.82) / 0.16, 0.0, 1.0);
  let pop_active = step(0.82, cycle) * (1.0 - smoothstep(0.93, 0.995, cycle));
  let pop_radius = radius * (1.0 + 0.8 * pop_phase);
  let pop_ring = smoothstep(pop_radius - 0.045, pop_radius - 0.012, distance)
    * (1.0 - smoothstep(pop_radius, pop_radius + 0.02, distance))
    * pop_active * (1.0 - pop_phase * 0.6);
  return vec4f(body, clamp(rim + crescent * 0.5 + pop_ring * 0.9, 0.0, 1.0), glint, shadow);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.62;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base + warp * mix(0.18, 0.58, turbulence);
  // The pool stays fixed in scene coordinates; evolving curl-noise swirls move the waves around in place.
  let churn = procedural_curl2(warped * 0.85 + vec2f(4.7, 13.1), phase * 0.7, params.seed);
  let churn_fine = procedural_curl2(warped * 1.9 + vec2f(21.4, 6.3), phase * 0.85 + 9.0, params.seed ^ 0x51ed270bu);
  let surface_warp = churn * mix(0.1, 0.3, turbulence) + churn_fine * mix(0.04, 0.1, turbulence);
  let surface_base = warped + surface_warp;

  // Viscous liquid surface: slow convection, caustic veins, and fine ripples drive colour and normals.
  let broad = procedural_fbm3(surface_base * 0.72, params.seed, 79u);
  let swirl = procedural_gradient_noise(surface_base * 1.85 + vec2f(3.7, 5.1), params.seed, 101u);
  let vein_domain = surface_base * 2.75 + vec2f(13.1, 5.3) + vec2f(swirl, -swirl) * turbulence * 0.35;
  let veins = procedural_gradient_noise(vein_domain, params.seed, 149u);
  let fine = procedural_gradient_noise(surface_base * 5.4 + vec2f(2.2, 8.8), params.seed, 173u);
  let surface_height = broad * 0.6 + swirl * 0.25 + veins * 0.08 + fine * mix(0.015, 0.05, turbulence);

  // The liquid fills the authored polygon with a fixed, wavy shoreline inside its boundary.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.34, 0.18, 1.2);
  let shore_inset = shore_width * 0.32;
  let shore_noise = procedural_fbm3(warped * 0.58 + vec2f(3.1, 7.7), params.seed, 211u) * 0.78
    + procedural_gradient_noise(warped * 1.35 + vec2f(11.2, 2.6), params.seed, 223u) * 0.22;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.18, 0.38, turbulence);
  let liquid_mask = smoothstep(0.0, shore_width * 0.38, shore_boundary);
  let meniscus = smoothstep(-0.02, 0.1, shore_boundary) * (1.0 - smoothstep(0.1, 0.37, shore_boundary));

  // Surface normals from the liquid height field, scaled back to grid units so zoom does not change shading.
  let grid_per_pixel = 1.0 / max(params.pixels_per_grid, 0.001);
  let slope = vec2f(dpdx(surface_height), dpdy(surface_height)) * grid_per_pixel * scale * 0.62;
  let normal = normalize(vec3f(-slope.x, -slope.y, 1.0));
  let light_direction = normalize(vec3f(-0.55, -0.68, 1.0));
  let half_vector = normalize(light_direction + vec3f(0.0, 0.0, 1.0));
  let diffuse = clamp(0.44 + 0.78 * max(dot(normal, light_direction), 0.0), 0.36, 1.22);
  let specular_raw = pow(max(dot(normal, half_vector), 0.0), 28.0);
  let specular_flat = pow(half_vector.z, 28.0);
  let specular_broad = max(specular_raw - specular_flat, 0.0);
  let specular_sharp = max(pow(max(dot(normal, half_vector), 0.0), 72.0) - pow(half_vector.z, 72.0), 0.0);

  // Depth absorption: shallow edges glow yellow-green, deep interior falls to rich emerald.
  let depth_from_edge = smoothstep(0.0, shore_width * 2.6, shore_boundary);
  let depth = clamp(0.15 + 0.58 * depth_from_edge + 0.42 * (broad * 0.5 + 0.5), 0.0, 1.0);
  let caustic = pow(clamp(1.0 - abs(veins) * 2.8, 0.0, 1.0), 2.4);
  let authored_hsv = rgb_to_hsv(params.color);
  let caustic_color = hsv_to_rgb(vec3f(
    fract(authored_hsv.x + mix(0.05, -0.02, depth)),
    clamp(authored_hsv.y * 0.7, 0.0, 1.0),
    1.0,
  ));
  let rim_color = hsv_to_rgb(vec3f(
    fract(authored_hsv.x + 0.035),
    clamp(authored_hsv.y * 0.85, 0.0, 1.0),
    1.0,
  ));
  let glint_color = hsv_to_rgb(vec3f(
    authored_hsv.x,
    clamp(authored_hsv.y * 0.16, 0.0, 1.0),
    1.0,
  ));
  var acid_color = hsv_to_rgb(vec3f(
    fract(authored_hsv.x + mix(0.07, -0.035, depth) + veins * 0.018),
    clamp(authored_hsv.y * mix(0.88, 1.18, depth), 0.0, 1.0),
    clamp(authored_hsv.z * mix(1.15, 0.06, depth), 0.03, 1.0),
  ));
  acid_color *= mix(0.42, 1.24, diffuse);
  acid_color += mix(acid_color, caustic_color, 0.76) * caustic * mix(0.28, 0.58, depth);
  acid_color += glint_color * (specular_broad * 0.9 + specular_sharp * 1.25) * mix(0.5, 1.0, depth_from_edge);
  let edge_shadow = smoothstep(0.04, 0.2, shore_boundary) * (1.0 - smoothstep(0.2, 0.5, shore_boundary));
  acid_color *= 1.0 - edge_shadow * 0.35;

  let bubble_a = acid_bubble(base * 1.65 + vec2f(5.7, 11.3), params.seed, params.time, 0u);
  let bubble_b = acid_bubble(base * 4.1 + vec2f(17.4, 2.9), params.seed ^ 0x9e3779b9u, params.time, 100u);
  let bubble_body = clamp(max(bubble_a.x, bubble_b.x * 0.62), 0.0, 1.0);
  let bubble_rim = clamp(max(bubble_a.y, bubble_b.y * 0.68), 0.0, 1.0);
  let bubble_glint = clamp(max(bubble_a.z, bubble_b.z * 0.72), 0.0, 1.0);
  let bubble_shadow = clamp(max(bubble_a.w, bubble_b.w * 0.72), 0.0, 1.0) * (1.0 - bubble_body * 0.55);
  acid_color *= 1.0 - bubble_shadow * 0.4;
  let bubble_tint = min(acid_color * 1.45 + glint_color * 0.08, vec3f(1.0));
  acid_color = mix(acid_color, bubble_tint, bubble_body * 0.4);
  acid_color = min(acid_color + rim_color * bubble_rim * 0.62 + glint_color * bubble_glint * 1.05, vec3f(1.0));
  acid_color += rim_color * meniscus * 0.32;
  acid_color = min(acid_color, vec3f(1.0));

  let alpha = clamp(params.opacity * params.transition * liquid_mask, 0.0, 1.0);
  return vec4f(acid_color * alpha, alpha);
}
