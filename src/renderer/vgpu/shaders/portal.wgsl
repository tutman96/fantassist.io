import { procedural_fbm3, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Portal: a circular gateway point effect with an opaque cosmic interior, a stable rotating
// swirl, an arcane segmented rim, and a soft outer halo.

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
  center: vec2f,
  time: f32,
  radius: f32,
  seed: u32,
  opacity: f32,
  swirl: f32,
  rim: f32,
  speed: f32,
  turbulence: f32,
  transition: f32,
  color: vec3f,
}

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) point_grid: vec2f,
  @location(1) local: vec2f,
}

@vertex fn vs_main(@location(0) local: vec2f) -> VertexOutput {
  let point_grid = params.center + local * params.radius;
  let point_target = point_grid * params.pixels_per_grid + params.grid_to_target_offset;
  var output: VertexOutput;
  output.position = vec4f(point_target / params.target_size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  output.point_grid = point_grid;
  output.local = local;
  return output;
}

fn portal_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn portal_hash_cell(cell: vec2i, seed: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let local = input.local;
  let r = length(local);
  if (r > 1.15) { discard; }
  let angle = atan2(local.y, local.x);
  let cycle = params.time * params.speed;
  let swirl = clamp(params.swirl, 0.0, 1.0);
  let rim = clamp(params.rim, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let generated_seed = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 23.0;

  let rim_center = 0.89;
  let rim_half = mix(0.035, 0.1, rim);
  let inner_limit = max(0.5, rim_center - rim_half - 0.015);
  let inner_r = clamp(r / inner_limit, 0.0, 1.2);

  // Stable bounded swirl: uniform rotation plus periodic shear, with looping noise motion.
  let base_spin = cycle * 1.15 - floor(cycle * 1.15 / 6.2831853) * 6.2831853;
  let shear = sin(cycle * 0.57 + inner_r * 5.1) * 0.32
    + sin(cycle * 0.89 - inner_r * 7.4) * 0.15;
  let twist = mix(1.05, 2.85, swirl);
  let spiral_radius = max(inner_r, 0.02);
  let spiral_angle = angle + log(spiral_radius + 0.04) * twist - base_spin - shear;
  let orbit = vec2f(cos(spiral_angle), sin(spiral_angle));
  let time_orbit = vec2f(cos(cycle * 0.18), sin(cycle * 0.18)) * 1.25;
  let time_orbit_fine = vec2f(cos(cycle * 0.3 + 1.7), sin(cycle * 0.3 + 1.7)) * 0.8;

  let arm_warp = portal_fbm01(orbit * 1.35 + vec2f(inner_r * 1.45, 0.0) + time_orbit + generated_seed, params.seed, 101u);
  let arm_detail = portal_fbm01(orbit * 2.45 + vec2f(inner_r * 2.9, 0.0) + time_orbit_fine + generated_seed, params.seed, 131u);
  let warp_strength = mix(0.55, 4.2, turbulence);
  let wave_a = 0.5 + 0.5 * sin(spiral_angle * 3.0 + arm_warp * warp_strength + 1.1);
  let wave_b = 0.5 + 0.5 * sin(spiral_angle * 6.0 - arm_detail * warp_strength * 0.85 + 2.2);
  let wave_c = 0.5 + 0.5 * sin(spiral_angle * 11.0 + arm_warp * warp_strength * 0.6 + 0.4);
  let arms = pow(wave_a, mix(3.3, 1.65, swirl)) * 0.82
    + pow(wave_b, 5.0) * 0.48
    + pow(wave_c, 8.0) * 0.24;
  let dust = portal_fbm01(orbit * 2.0 + vec2f(inner_r * 1.8, 0.0) + time_orbit * 0.7 + generated_seed * 0.35, params.seed, 151u);
  let lanes = smoothstep(0.3, 0.82, dust);
  let inner_energy = clamp(arms * (0.48 + 0.7 * lanes) * mix(0.62, 1.16, swirl), 0.0, 1.6);

  // Starfield inside the gateway, slowly orbiting and twinkling.
  let star_coord = local * 17.0;
  let star_cell = vec2i(floor(star_coord));
  let star_local = fract(star_coord);
  let star_presence = portal_hash_cell(star_cell, params.seed, 201u);
  let star_center = vec2f(0.28, 0.28) + 0.44 * vec2f(
    portal_hash_cell(star_cell, params.seed, 203u),
    portal_hash_cell(star_cell, params.seed, 205u),
  );
  let star_delta = (star_local - star_center) / 0.12;
  let star_twinkle = 0.55 + 0.45 * sin(params.time * (1.2 + params.speed * 2.6) + star_presence * 43.0);
  let stars = exp(-dot(star_delta, star_delta) * 4.0) * step(0.78, star_presence) * star_twinkle;

  // Arcane segmented rim with noise-broken runes and a bright inner edge.
  let rim_distance = (r - rim_center) / rim_half;
  let rim_mask = 1.0 - smoothstep(0.55, 1.0, abs(rim_distance));
  let rim_soft = exp(-rim_distance * rim_distance * 0.7);
  let rune_coord = vec2f(cos(angle + base_spin * 0.3), sin(angle + base_spin * 0.3));
  let rune_noise = portal_fbm01(rune_coord * 2.1 + vec2f(r * 2.3, 0.0) + time_orbit, params.seed, 171u);
  let rune_wave = 0.5 + 0.5 * sin(angle * 18.0 - base_spin * 2.4 + rune_noise * 3.2);
  let runes = smoothstep(0.25, 0.78, rune_wave + rim_soft * 0.35);
  let rim_core = rim_mask * (0.72 + 0.28 * runes);
  let rim_glow = rim_soft * (0.42 + 0.22 * runes);

  // Outer halo and interior masks.
  let interior_mask = 1.0 - smoothstep(inner_limit - 0.025, inner_limit + 0.035, r);
  let halo_falloff = 1.0 - smoothstep(0.98, 1.14, r);
  let halo = exp(-pow((r - 0.995) / 0.1, 2.0)) * 0.55 * halo_falloff;
  let outer_alpha = halo_falloff * (rim_glow * 0.65 + halo);

  let authored = params.color;
  let deep = authored * vec3f(0.07, 0.06, 0.15) + vec3f(0.004, 0.003, 0.01);
  let mid = authored * 0.58;
  let hot = mix(authored, vec3f(1.0), 0.72);

  var portal_color = mix(deep, mid, smoothstep(0.05, 0.55, inner_energy));
  portal_color = mix(portal_color, hot, smoothstep(0.5, 1.15, inner_energy));
  let core = exp(-inner_r * inner_r * 10.0);
  portal_color += hot * core * 0.28;
  let star_color = mix(authored, vec3f(1.0), 0.86);
  portal_color += star_color * stars * 0.95;

  // Rim + halo composite on top of the interior.
  let rim_edge = smoothstep(inner_limit - 0.02, inner_limit + 0.02, r);
  portal_color = mix(portal_color, hot * 1.02, clamp(rim_core * 0.85, 0.0, 0.95));
  portal_color += hot * rim_glow * 0.35;
  portal_color += hot * halo * 0.5;
  let band = exp(-pow((r - inner_limit) / 0.07, 2.0));
  portal_color += hot * band * 0.25 * rim_edge;
  portal_color = min(portal_color, vec3f(1.0));

  let interior_alpha = interior_mask * (0.9 + 0.08 * swirl);
  let alpha = clamp(params.opacity * params.transition * clamp(max(interior_alpha, outer_alpha), 0.0, 1.0), 0.0, 1.0);
  let pulse = 0.95 + 0.05 * sin(params.time * (1.3 + params.speed * 2.0) + r * 9.0);
  return vec4f(portal_color * alpha * pulse, alpha);
}
