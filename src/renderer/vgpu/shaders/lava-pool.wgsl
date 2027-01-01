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
  let warped = base + warp * mix(0.15, 0.5, turbulence);

  // The pool stays anchored in scene coordinates; evolving curl-noise swirls creep the melt in place.
  let churn = procedural_curl2(warped * 0.85 + vec2f(4.7, 13.1), phase * 0.55, params.seed);
  let churn_fine = procedural_curl2(warped * 1.85 + vec2f(21.4, 6.3), phase * 0.7 + 9.0, params.seed ^ 0x51ed270bu);
  let surface_warp = churn * mix(0.1, 0.28, turbulence) + churn_fine * mix(0.04, 0.1, turbulence);
  let lava_domain = warped + surface_warp;

  // Crust plates and active crack networks.
  let primary = lava_plate_edge(lava_domain * 0.72 + vec2f(1.3, 4.1), params.seed);
  let secondary = lava_plate_edge(lava_domain * 1.85 + vec2f(7.1, 3.7), params.seed ^ 0x9e3779b9u);
  let activity_field = lava_fbm01(lava_domain * 0.62 + vec2f(3.1, 9.4), params.seed, 79u);
  let activity = 0.12 + 0.88 * smoothstep(0.35, 0.8, activity_field);
  let core_width = 0.028 + 0.05 * lava_grad01(lava_domain * 1.25 + vec2f(42.0, 13.0), params.seed, 83u);
  let core = 1.0 - smoothstep(0.0, core_width, primary);

  let wash_field = lava_fbm01(lava_domain * 0.5 + vec2f(17.0, 2.0), params.seed, 101u);
  let window_low = mix(0.54, 0.7, crust);
  let window_high = mix(0.72, 0.88, crust);
  let window = smoothstep(window_low, window_high, wash_field);
  let flank_field = lava_grad01(lava_domain * 1.05 + vec2f(6.0, 21.0), params.seed, 107u);
  let flank = (1.0 - smoothstep(0.04, 0.3, primary)) * smoothstep(0.5, 0.74, flank_field);
  let wash = clamp(window + flank * 0.9, 0.0, 1.0);
  let islands = smoothstep(mix(0.46, 0.3, crust), mix(0.68, 0.55, crust), flank_field);

  let melt_base = clamp(core * (0.4 + 0.6 * activity) + wash * (1.0 - islands * 0.92), 0.0, 1.0);
  let wash_rim = smoothstep(0.06, 0.22, wash) * (1.0 - smoothstep(0.25, 0.75, wash));
  let island_rim = islands * (1.0 - islands) * 4.0 * wash;
  let rim = clamp(wash_rim + island_rim * 0.6, 0.0, 1.0) * (0.4 + 0.6 * activity);

  // A soft streaky cooling skin pulls fresh melt back toward dark rock.
  let streak_coarse = procedural_value_noise(vec2f(lava_domain.x * 3.1, lava_domain.y * 1.05) + vec2f(4.7, 9.2), params.seed, 131u);
  let streak_fine = procedural_value_noise(vec2f(lava_domain.x * 7.4, lava_domain.y * 2.2) + vec2f(11.0, 3.5), params.seed, 137u);
  let skin = smoothstep(0.36, 0.74, streak_coarse * 0.72 + streak_fine * 0.28);
  let core_heat = core * (0.4 + 0.6 * activity) * (1.0 - skin * 0.25);
  let wash_heat = wash * (1.0 - islands * 0.92) * (1.0 - skin * 0.95);
  let melt_heat = clamp(core_heat + wash_heat, 0.0, 1.0) * (0.72 + 0.28 * activity) + rim * 0.55;
  let skinned = smoothstep(0.55, 0.9, skin) * wash * 0.9;
  let melt_cover = clamp(melt_base - skinned + rim * 0.5, 0.0, 1.0);

  // A dim ember fringe seeps through the rock grain around active cracks and melt.
  let warm_wide = clamp((1.0 - smoothstep(0.0, 0.32, primary)) * 0.8 + smoothstep(0.08, 0.55, wash), 0.0, 1.0);
  let warm_falloff = warm_wide * warm_wide;
  let fine_crack = (1.0 - smoothstep(0.0, 0.035, secondary)) * 0.4 * activity * activity;
  let halo = (1.0 - smoothstep(0.0, 0.38, primary)) * 0.22 * (0.3 + 0.7 * activity);
  let grain = procedural_value_noise(lava_domain * 11.5 + vec2f(7.0, 19.0), params.seed, 151u);
  let crevice = 1.0 - smoothstep(0.24, 0.52, grain);
  let embers = crevice * warm_wide * (0.25 + 0.75 * activity) * 0.7;
  let glow_base = warm_falloff * 0.15;
  let heat_sans_seep = melt_heat + glow_base * (1.0 - melt_cover);
  let fringe_seepable = (fine_crack + halo + embers) * (1.0 - melt_cover);
  let seep = 1.0 - smoothstep(0.25, 0.62, grain);
  let pulse_phase = procedural_value_noise(lava_domain * 0.55 + vec2f(13.0, 2.0), params.seed, 163u);
  let pulse = 0.9 + 0.1 * sin(params.time * (1.2 + params.speed * 1.8) + pulse_phase * 6.2831853);
  let heat = clamp((heat_sans_seep + fringe_seepable * seep) * pulse, 0.0, 1.0);

  // Blackbody ramp relative to the authored colour: deep ember red to white-hot seams.
  let kelvin = mix(900.0, 2500.0, smoothstep(0.0, 1.0, heat));
  let reference = 1550.0;
  let reference_chroma = max(blackbodyChroma(reference), vec3f(0.0001));
  let chroma = clamp(blackbodyChroma(kelvin) / reference_chroma, vec3f(0.3), vec3f(2.2));
  let luminance = clamp(blackbodyLuminance(kelvin, reference), 0.1, 2.1);
  let molten_color = min(params.color * chroma * luminance, vec3f(1.0));

  let crust_variation = 0.62 + 0.38 * lava_grad01(lava_domain * 2.4 + vec2f(5.0, 8.0), params.seed, 211u);
  var crust_color = vec3f(0.028, 0.025, 0.023) * crust_variation;
  crust_color = mix(crust_color, crust_color + params.color * 0.02, 1.0 - crust_variation);
  let glow_mix = smoothstep(0.015, 0.32, heat);
  var lava_color = mix(crust_color, molten_color, glow_mix);
  lava_color += params.color * 0.055 * heat * (1.0 - melt_cover);

  // Fixed wavy shoreline with a chilled dark rock rim.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.34, 0.18, 1.2);
  let shore_inset = shore_width * 0.32;
  let shore_noise = lava_fbm01(warped * 0.58 + vec2f(3.1, 7.7), params.seed, 223u) * 0.78
    + lava_grad01(warped * 1.35 + vec2f(11.2, 2.6), params.seed, 227u) * 0.22 - 0.5;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.62, 1.3, turbulence);
  let liquid_mask = smoothstep(0.0, shore_width * 0.38, shore_boundary);
  let rim_rock = smoothstep(-0.02, 0.14, shore_boundary) * (1.0 - smoothstep(0.14, 0.46, shore_boundary));
  lava_color = mix(lava_color, crust_color, rim_rock * 0.82);
  let ember_edge = smoothstep(0.0, 0.08, shore_boundary) * (1.0 - smoothstep(0.08, 0.24, shore_boundary));
  lava_color += params.color * 0.08 * ember_edge;
  lava_color = min(lava_color, vec3f(1.0));

  let alpha = clamp(params.opacity * params.transition * liquid_mask, 0.0, 1.0);
  return vec4f(lava_color * alpha, alpha);
}
