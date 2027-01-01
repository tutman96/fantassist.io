import { blackbodyChroma, blackbodyLuminance } from "./blackbody-color.wgsl";
import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32, procedural_value_noise } from "./procedural-noise.wgsl";

// Lava Pool adapts the cracked-crust and molten-seam look of the vgpu registry example
// `example:three-tsl` Lava material (MIT, Copyright (c) 2025 Vercel, Inc.) to a fixed
// top-down polygon: Voronoi crust plates, active crack networks, molten washes and
// floating crust islands feed a blackbody temperature ramp.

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
  crust: f32,
  pool_scale: f32,
  speed: f32,
  turbulence: f32,
  min_temperature: f32,
  max_temperature: f32,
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

fn lava_hash(point: vec2f, seed: u32, channel: u32) -> u32 {
  let cell = vec2i(floor(point));
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return procedural_hash_u32(mixed);
}

fn lava_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.9 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn lava_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

// Distance to the nearest Voronoi crust-plate boundary (0 at a crack).
fn lava_plate_edge(point: vec2f, seed: u32) -> f32 {
  let cell = vec2i(floor(point));
  let local = fract(point);
  var nearest = 8.0;
  var second = 8.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2i(x, y);
      let hash = lava_hash(vec2f(cell + offset), seed, 401u);
      let jitter = vec2f(f32(hash & 0xffffu), f32(hash >> 16u)) / 65535.0;
      let delta = vec2f(offset) + jitter - local;
      let distance = dot(delta, delta);
      if (distance < nearest) {
        second = nearest;
        nearest = distance;
      } else if (distance < second) {
        second = distance;
      }
    }
  }
  return sqrt(second) - sqrt(nearest);
}

// Author color tinted by physical blackbody chroma and luminance from the shared curves.
fn lava_blackbody_color(heat: f32, authored: vec3f, min_temperature: f32, max_temperature: f32) -> vec3f {
  let x = clamp(heat, 0.0, 1.0);
  let kelvin = mix(clamp(min_temperature, 400.0, 10000.0), clamp(max_temperature, 400.0, 10000.0), x * x);
  let reference = 6000.0;
  let reference_chroma = max(blackbodyChroma(reference), vec3f(0.0001));
  let chroma = clamp(blackbodyChroma(kelvin) / reference_chroma, vec3f(0.25), vec3f(1.6));
  let compressed_luminance = pow(max(blackbodyLuminance(kelvin, reference), 0.0001), 0.12);
  let brightness = min(compressed_luminance * (0.55 + 0.45 * x), 1.3);
  return min(authored * chroma * brightness, vec3f(1.0));
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let crust = clamp(params.crust, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.58;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base + warp * mix(0.06, 0.24, turbulence);

  // The pool stays anchored in scene coordinates; subtle evolving curl-noise churn creeps the melt in place.
  let churn = procedural_curl2(warped * 0.95 + vec2f(4.7, 13.1), phase * 0.5, params.seed);
  let churn_fine = procedural_curl2(warped * 2.05 + vec2f(21.4, 6.3), phase * 0.62 + 9.0, params.seed ^ 0x51ed270bu);
  let surface_warp = churn * mix(0.04, 0.12, turbulence) + churn_fine * mix(0.015, 0.045, turbulence);
  let lava_domain = warped + surface_warp;

  // Crust plates and active crack networks.
  let primary = lava_plate_edge(lava_domain * 1.05 + vec2f(1.3, 4.1), params.seed);
  let secondary = lava_plate_edge(lava_domain * 2.45 + vec2f(7.1, 3.7), params.seed ^ 0x9e3779b9u);
  let activity_field = lava_fbm01(lava_domain * 0.62 + vec2f(3.1, 9.4), params.seed, 79u);
  let activity = 0.06 + 0.94 * smoothstep(0.4, 0.82, activity_field);
  let core_width = 0.016 + 0.03 * lava_grad01(lava_domain * 1.25 + vec2f(42.0, 13.0), params.seed, 83u);
  let core = 1.0 - smoothstep(0.0, core_width, primary);
  let fine_core = (1.0 - smoothstep(0.0, 0.012 + 0.01 * activity, secondary)) * activity * activity * 0.65;

  let wash_field = lava_fbm01(lava_domain * 0.56 + vec2f(17.0, 2.0), params.seed, 101u);
  let window_low = mix(0.66, 0.82, crust);
  let window_high = mix(0.82, 0.94, crust);
  let window = smoothstep(window_low, window_high, wash_field);
  let flank_field = lava_grad01(lava_domain * 1.18 + vec2f(6.0, 21.0), params.seed, 107u);
  let flank = (1.0 - smoothstep(0.03, 0.16, primary)) * smoothstep(0.56, 0.78, flank_field);
  let wash = clamp(window + flank * 0.7, 0.0, 1.0);
  let islands = smoothstep(mix(0.42, 0.24, crust), mix(0.62, 0.48, crust), lava_grad01(lava_domain * 1.55 + vec2f(9.0, 2.0), params.seed, 109u));

  let melt_base = clamp(core * (0.25 + 0.75 * activity) + fine_core + wash * (1.0 - islands * 0.94), 0.0, 1.0);
  let wash_rim = smoothstep(0.06, 0.22, wash) * (1.0 - smoothstep(0.24, 0.68, wash));
  let island_rim = islands * (1.0 - islands) * 4.0 * wash;
  let rim = clamp(wash_rim + island_rim * 0.55, 0.0, 1.0) * (0.35 + 0.65 * activity);

  // A soft streaky cooling skin pulls fresh melt back toward dark rock.
  let streak_coarse = procedural_value_noise(vec2f(lava_domain.x * 3.1, lava_domain.y * 1.05) + vec2f(4.7, 9.2), params.seed, 131u);
  let streak_fine = procedural_value_noise(vec2f(lava_domain.x * 7.4, lava_domain.y * 2.2) + vec2f(11.0, 3.5), params.seed, 137u);
  let skin = smoothstep(0.32, 0.7, streak_coarse * 0.72 + streak_fine * 0.28);
  let skinned = smoothstep(0.5, 0.88, skin) * wash * 0.88;

  // Crust coverage: crust = 0 leaves an entirely molten pool; rising crust grows dark plates from the cracks.
  let crust_coarse = lava_fbm01(lava_domain * 1.0 + vec2f(5.0, 8.0), params.seed, 211u);
  let crust_fine = lava_grad01(lava_domain * 3.4 + vec2f(13.0, 21.0), params.seed, 223u);
  let rock_value = clamp(crust_coarse * 0.58 + crust_fine * 0.42, 0.0, 1.0);
  let crust_pit = procedural_value_noise(lava_domain * 14.0 + vec2f(2.0, 17.0), params.seed, 227u);
  let plate_interior = smoothstep(0.008, 0.14, primary);
  let crust_field = clamp(plate_interior * (0.25 + 0.5 * crust_coarse) - window * 0.28 - skinned * 0.12, 0.0, 1.0);
  let crust_threshold = mix(0.8, 0.02, crust);
  let crust_mask = smoothstep(crust_threshold - 0.04, crust_threshold + 0.04, crust_field);

  let core_heat = core * (0.3 + 0.7 * activity) * (1.0 - skin * 0.35);
  let wash_heat = wash * (1.0 - islands * 0.94) * (1.0 - skin * 0.95);
  let melt_heat = clamp(core_heat + wash_heat + fine_core * 0.7, 0.0, 1.0) * (0.7 + 0.3 * activity) + rim * 0.45;
  let melt_cover = clamp(melt_base - skinned + rim * 0.45, 0.0, 1.0);

  // A dim ember fringe seeps through the rock grain around active cracks and melt.
  let warm_wide = clamp((1.0 - smoothstep(0.0, 0.22, primary)) * 0.65 + smoothstep(0.1, 0.55, wash), 0.0, 1.0);
  let warm_falloff = warm_wide * warm_wide;
  let halos = (1.0 - smoothstep(0.0, 0.26, primary)) * 0.18 * (0.3 + 0.7 * activity);
  let grain = procedural_value_noise(lava_domain * 11.5 + vec2f(7.0, 19.0), params.seed, 151u);
  let crevice = 1.0 - smoothstep(0.24, 0.52, grain);
  let embers = crevice * warm_wide * (0.25 + 0.75 * activity) * 0.65;
  let glow_base = warm_falloff * 0.12;
  let heat_sans_seep = melt_heat + glow_base * (1.0 - melt_cover);
  let fringe_seepable = (fine_core * 0.5 + halos + embers) * (1.0 - melt_cover);
  let seep = 1.0 - smoothstep(0.25, 0.62, grain);
  let pulse_phase = procedural_value_noise(lava_domain * 0.55 + vec2f(13.0, 2.0), params.seed, 163u);
  let pulse = 0.93 + 0.07 * sin(params.time * (1.2 + params.speed * 1.8) + pulse_phase * 6.2831853);
  let molten_heat = clamp(
    0.34 + 0.32 * wash_field + 0.2 * streak_coarse + 0.16 * streak_fine
      + 0.22 * core + 0.12 * fine_core + 0.08 * activity,
    0.0,
    1.0,
  );
  let crust_heat = clamp(heat_sans_seep + fringe_seepable * seep, 0.0, 1.0);
  let heat = clamp(mix(molten_heat, crust_heat, crust_mask) * pulse, 0.0, 1.0);

  let molten_color = lava_blackbody_color(heat, params.color, params.min_temperature, params.max_temperature);
  var crust_color = mix(vec3f(0.012, 0.011, 0.011), vec3f(0.085, 0.07, 0.06), rock_value);
  crust_color *= 0.82 + 0.32 * crust_pit;
  let crust_glow = clamp(fringe_seepable * seep + core * 0.5 + fine_core * 0.35, 0.0, 1.0) * crust_mask;
  let crust_glow_color = lava_blackbody_color(clamp(crust_heat + core * 0.25, 0.0, 1.0), params.color, params.min_temperature, params.max_temperature);
  var lava_color = mix(molten_color, crust_color + crust_glow_color * 0.35 * crust_glow, crust_mask);

  // Fixed wavy shoreline with a chilled dark rock rim.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.34, 0.18, 1.2);
  let shore_inset = shore_width * 0.32;
  let shore_noise = lava_fbm01(warped * 0.58 + vec2f(3.1, 7.7), params.seed, 229u) * 0.78
    + lava_grad01(warped * 1.35 + vec2f(11.2, 2.6), params.seed, 233u) * 0.22 - 0.5;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.62, 1.3, turbulence);
  let liquid_mask = smoothstep(0.0, shore_width * 0.38, shore_boundary);
  let rim_rock = smoothstep(-0.02, 0.14, shore_boundary) * (1.0 - smoothstep(0.14, 0.46, shore_boundary))
    * smoothstep(0.0, 0.18, crust);
  lava_color = mix(lava_color, crust_color, rim_rock * 0.86);
  let ember_edge = smoothstep(0.0, 0.08, shore_boundary) * (1.0 - smoothstep(0.08, 0.24, shore_boundary));
  lava_color += lava_blackbody_color(0.32, params.color, params.min_temperature, params.max_temperature) * 0.12 * ember_edge;
  lava_color = min(lava_color, vec3f(1.0));

  let alpha = clamp(params.opacity * params.transition * liquid_mask, 0.0, 1.0);
  return vec4f(lava_color * alpha, alpha);
}
