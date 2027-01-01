import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Underwater Caustics: a fixed top-down water polygon with shimmering refracted-light
// networks, layered depth tint, and a soft wavy shoreline.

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

fn caustic_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn caustic_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

// Returns (distance to the nearest caustic cell boundary, per-cell random value).
fn caustic_cell(point: vec2f, seed: u32) -> vec2f {
  let cell = vec2i(floor(point));
  let local = fract(point);
  var nearest = 8.0;
  var second = 8.0;
  var cell_hash = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2i(x, y);
      let jitter = vec2f(
        caustic_hash_cell(cell + offset, seed, 401u),
        caustic_hash_cell(cell + offset, seed, 409u),
      );
      let delta = vec2f(offset) + jitter - local;
      let distance = dot(delta, delta);
      if (distance < nearest) {
        second = nearest;
        nearest = distance;
        cell_hash = caustic_hash_cell(cell + offset, seed, 419u);
      } else if (distance < second) {
        second = distance;
      }
    }
  }
  return vec2f(sqrt(second) - sqrt(nearest), cell_hash);
}

// Iterative sine-warped interference field tracing refracted-light filaments.
// Returns (sharp filament core, broad soft glow) from the same field evaluation.
fn caustic_wave(uv: vec2f, time: f32) -> vec2f {
  let p = uv * 6.28318530718 - 250.0;
  var i = p;
  var c = 1.0;
  let inten = 0.005;
  for (var n = 0u; n < 4u; n = n + 1u) {
    let t = time * (1.0 - (3.5 / f32(n + 1u)));
    i = p + vec2f(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
    c += 1.0 / length(vec2f(p.x / (sin(i.x + t) / inten), p.y / (cos(i.y + t) / inten)));
  }
  c /= 4.0;
  c = 1.17 - pow(c, 1.4);
  let level = abs(c);
  return vec2f(
    clamp(pow(level, 8.0), 0.0, 1.0),
    clamp(pow(level, 4.0) * 0.5, 0.0, 1.0),
  );
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let intensity = clamp(params.intensity, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;

  // The water stays anchored to its polygon; slow evolving warp bends the refracted
  // light field in place without moving the pattern off the authored area.
  let warp_domain = base * 0.24 + vec2f(phase * 0.16, -phase * 0.12);
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let churn = procedural_curl2(base * 0.3 + vec2f(3.7, 8.1), phase * 0.42, params.seed);
  let wave_base = base * 0.7 + warp * mix(0.22, 0.55, turbulence) + churn * mix(0.08, 0.24, turbulence);

  let primary = caustic_wave(wave_base, phase);
  let secondary = caustic_wave(mat2x2f(0.622, -0.783, 0.783, 0.622) * wave_base * 1.33 + vec2f(0.41, 0.23), phase * 0.79 + 11.0);
  let activity = caustic_fbm01(base * 0.55 + vec2f(2.9, 6.2), params.seed, 79u);
  let ripple = caustic_grad01(base * 1.18 + churn * 0.5 + vec2f(4.1, 11.7), params.seed, 101u);
  let core = clamp(
    primary.x * (0.45 + 0.55 * activity)
      + secondary.x * 0.46
      + primary.x * secondary.x * 1.05
      + primary.x * secondary.y * 0.4,
    0.0,
    1.0,
  );
  let halo = clamp(primary.y * (0.35 + 0.65 * activity) + secondary.y * 0.42 + primary.y * secondary.y * 0.55, 0.0, 1.0);
  let shimmer = clamp(core * 1.25 + halo * 0.3, 0.0, 1.0);

  let authored = params.color;
  let authored_max = max(max(authored.r, authored.g), authored.b);
  let tint = authored / max(authored_max, 0.001);
  let rich = mix(authored, tint * tint * authored_max, 0.6);
  let deep = rich * 0.09 + vec3f(0.002, 0.004, 0.006);
  let body = rich * 0.36 + vec3f(0.006, 0.012, 0.02);
  let glow_color = mix(rich, vec3f(1.0), 0.35);
  let core_color = mix(rich, vec3f(1.0), 0.82);
  let water_color = mix(deep, body, activity * 0.55 + ripple * 0.25);
  var color = mix(water_color, glow_color, clamp(halo * intensity * 0.78, 0.0, 1.0));
  color = mix(color, core_color, clamp(shimmer * intensity * 1.35, 0.0, 1.0));
  color += core_color * core * core * intensity * 0.28;

  // Fixed wavy shoreline with a bright rippling waterline.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.32, 0.2, 1.2);
  let shore_inset = shore_width * 0.32;
  let shore_noise = caustic_fbm01(base * 0.56 + vec2f(3.2, 7.9), params.seed, 211u) * 0.78
    + caustic_grad01(base * 1.3 + vec2f(11.2, 2.6), params.seed, 223u) * 0.22 - 0.5;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.5, 1.15, turbulence);
  let water_mask = smoothstep(0.0, shore_width * 0.34, shore_boundary);
  let waterline = smoothstep(-0.02, 0.1, shore_boundary) * (1.0 - smoothstep(0.1, 0.38, shore_boundary));
  color = mix(color, mix(authored, vec3f(1.0), 0.55), waterline * 0.32);
  color = min(color, vec3f(1.0));

  let alpha = clamp(params.opacity * params.transition * water_mask * (0.17 + 0.11 * activity + shimmer * intensity * 0.68 + waterline * 0.16), 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
