import { procedural_fbm3, procedural_hash_u32, procedural_value_noise } from "./procedural-noise.wgsl";

// Vortex: a fixed top-down maelstrom centered on the authored polygon with a configurable
// open eye, log-spiral arms, bounded periodic shear, turbulent eddies, and orbiting flecks.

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
  swirl: f32,
  eye_size: f32,
  direction: f32,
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

fn polygon_center() -> vec2f {
  var twice_area = 0.0;
  var weighted = vec2f(0.0);
  var previous = params.polygon_vertex_count - 1u;
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    let a = polygon_vertices[previous];
    let b = polygon_vertices[index];
    let cross = a.x * b.y - b.x * a.y;
    twice_area += cross;
    weighted += (a + b) * cross;
    previous = index;
  }
  if (abs(twice_area) > 0.0001) {
    return weighted / (3.0 * twice_area);
  }
  var average = vec2f(0.0);
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    average += polygon_vertices[index];
  }
  return average / max(f32(params.polygon_vertex_count), 1.0);
}

fn polygon_radius(center: vec2f) -> f32 {
  var radius = 0.0;
  for (var index = 0u; index < params.polygon_vertex_count; index++) {
    radius = max(radius, length(polygon_vertices[index] - center));
  }
  return max(radius, 0.0001);
}

fn vortex_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let generated_seed = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 31.0;
  let center = polygon_center();
  let max_radius = polygon_radius(center);
  let delta = input.point_grid - center;
  let radial = clamp(length(delta) / max_radius, 0.0, 1.15);
  let angle = atan2(delta.y, delta.x);
  let cycle = params.time * params.speed;
  let swirl = clamp(params.swirl, 0.0, 1.0);
  let eye_size = clamp(params.eye_size, 0.0, 0.7);
  let direction = select(-1.0, 1.0, params.direction >= 0.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let detail = max_radius / 2.4;
  let relative_radius = clamp((radial - eye_size) / max(1.0 - eye_size, 0.15), 0.0, 1.2);
  let radial_detail = relative_radius * detail;

  // Uniform spin rotates the whole maelstrom; bounded periodic shear breathes the arms without
  // accumulating windings, so long-running sessions stay stable instead of collapsing into lines.
  let base_spin = cycle * 1.35 - floor(cycle * 1.35 / 6.2831853) * 6.2831853;
  let spin = base_spin * direction;
  let shear = sin(cycle * 0.55 + relative_radius * 5.2) * 0.34
    + sin(cycle * 0.91 - relative_radius * 7.8) * 0.16;
  let twist = mix(0.85, 2.85, swirl) * direction;
  let spiral_radius = max(relative_radius, 0.015);
  let spiral_angle = angle + log(spiral_radius + 0.035) * twist - spin - shear;
  let orbit = vec2f(cos(spiral_angle), sin(spiral_angle));

  let time_orbit = vec2f(cos(cycle * 0.19), sin(cycle * 0.19)) * 1.35;
  let time_orbit_fine = vec2f(cos(cycle * 0.31 + 1.7), sin(cycle * 0.31 + 1.7)) * 0.85;
  let arm_warp = vortex_fbm01(orbit * 1.35 + vec2f(radial_detail * 0.95, 0.0) + time_orbit + generated_seed, params.seed, 101u);
  let arm_detail = vortex_fbm01(orbit * 2.4 + vec2f(radial_detail * 2.1, 0.0) + time_orbit_fine + generated_seed, params.seed, 131u);
  let warp_strength = mix(0.6, 4.4, turbulence);

  let wave_a = 0.5 + 0.5 * sin(spiral_angle * 3.0 + arm_warp * warp_strength + 1.2);
  let wave_b = 0.5 + 0.5 * sin(spiral_angle * 6.0 - arm_detail * warp_strength * 0.85 + 2.4);
  let wave_c = 0.5 + 0.5 * sin(spiral_angle * 11.0 + arm_warp * warp_strength * 0.6 + 0.7);
  let arms_a = pow(wave_a, mix(3.4, 1.65, swirl));
  let arms_b = pow(wave_b, 5.2) * 0.52;
  let arms_c = pow(wave_c, 8.0) * 0.26;
  let arm_field = (arms_a * 0.82 + arms_b + arms_c) * mix(0.72, 1.2, swirl);

  // Ragged dust lanes and tiny orbiting flecks follow the same spiral.
  let dust = vortex_fbm01(orbit * 2.1 + vec2f(radial_detail * 1.55, 0.0) + time_orbit * 0.7 + generated_seed * 0.37, params.seed, 151u);
  let lanes = smoothstep(0.32, 0.82, dust);
  let fleck_noise = procedural_value_noise(orbit * 4.2 + vec2f(radial_detail * 4.6, 0.0) + time_orbit_fine * 0.9 + generated_seed, params.seed, 181u);
  let flecks = smoothstep(0.8, 0.94, fleck_noise) * (0.35 + 0.65 * lanes);

  let eye_distance = (radial - (eye_size + 0.042)) / max(0.032, 0.03 + eye_size * 0.1);
  let eye_ring = exp(-eye_distance * eye_distance);
  let eye_open = smoothstep(eye_size - 0.015, eye_size + 0.055, radial);
  let fade_start = min(0.9, max(0.68, eye_size + 0.08));
  let outer_fade = 1.0 - smoothstep(fade_start, 1.04, radial);
  let edge_distance = polygon_edge_distance(input.point_grid);
  let edge_fade = smoothstep(0.0, max(max_radius * 0.12, 0.18), edge_distance);
  let envelope = outer_fade * edge_fade;

  let energy = clamp(
    (arm_field * (0.5 + 0.72 * lanes) * eye_open * envelope
      + eye_ring * 0.95 * envelope
      + flecks * (0.35 + 0.8 * lanes) * eye_open * envelope) * mix(0.85, 1.12, swirl),
    0.0,
    1.6,
  );
  let pulse = 0.94 + 0.06 * sin(cycle * (2.2 + params.speed * 2.0) + radial * 8.0);

  let authored = params.color;
  let deep = authored * vec3f(0.1, 0.13, 0.2) + vec3f(0.004, 0.007, 0.014);
  let mid = authored * 0.76;
  let hot = mix(authored, vec3f(1.0), 0.7);
  var vortex_color = mix(deep, mid, smoothstep(0.06, 0.48, energy));
  vortex_color = mix(vortex_color, hot, smoothstep(0.45, 1.08, energy));
  vortex_color += hot * eye_ring * 0.38;
  vortex_color += hot * flecks * 0.42 * envelope;
  vortex_color = min(vortex_color, vec3f(1.0));

  let haze = 0.11 * envelope * eye_open;
  let alpha = clamp(params.opacity * params.transition * clamp(energy * 0.78 + haze, 0.0, 1.0) * pulse, 0.0, 1.0);
  return vec4f(vortex_color * alpha, alpha);
}
