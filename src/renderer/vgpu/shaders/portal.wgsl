import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32, procedural_value_noise } from "./procedural-noise.wgsl";

// Portal: a circular gateway point effect with a deep nebula interior, a blazing irregular
// rim, comet-like tangential sparks, and a saturated halo.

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

fn portal_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

fn portal_val01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.9 * procedural_value_noise(point, seed, channel), 0.0, 1.0);
}

fn portal_hash_bits(cell: vec2i, seed: u32, channel: u32) -> u32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return procedural_hash_u32(mixed);
}

fn portal_hash_cell(cell: vec2i, seed: u32, channel: u32) -> f32 {
  return f32(portal_hash_bits(cell, seed, channel)) / 4294967295.0;
}

// Comet-like tangential spark arcs. Returns (white-hot core, colored glow).
fn portal_sparks(
  angle: f32,
  r: f32,
  cells: f32,
  radial_min: f32,
  radial_max: f32,
  tail_scale: f32,
  spin: f32,
  cycle: f32,
  seed: u32,
  channel: u32,
) -> vec2f {
  let turn = fract((angle - spin + 3.14159265) / 6.2831853);
  let coord = turn * cells;
  let cell = i32(floor(coord));
  let local = fract(coord);
  let cell_id = vec2i(cell, i32(channel));
  let bits = portal_hash_bits(cell_id, seed, channel);
  let bits_b = portal_hash_bits(cell_id, seed, channel + 1u);
  let presence = f32(bits & 255u) / 255.0;
  // Keep derivative queries ahead of the per-cell early return so they stay in uniform control flow.
  let pixel_turn = max(fwidth(coord), 0.0005);
  let pixel_radius = max(fwidth(r), 0.0003);
  if (presence < 0.38) { return vec2f(0.0); }
  let center = 0.24 + 0.52 * f32((bits >> 8u) & 255u) / 255.0;
  let radial_random = f32((bits >> 16u) & 255u) / 255.0;
  let spark_radius = mix(radial_min, radial_max, radial_random * radial_random);
  let tail_raw = (0.055 + 0.1 * f32((bits >> 24u) & 255u) / 255.0) * tail_scale;
  let tail = max(tail_raw, pixel_turn * 2.0);
  let spark_width_raw = 0.005 + 0.013 * f32(bits_b & 255u) / 255.0;
  let spark_width = max(spark_width_raw, pixel_radius * 1.6);
  let spark_scale = sqrt(spark_width_raw / spark_width) * sqrt(tail_raw / tail);
  let local_delta = local - center;
  let forward = local_delta > 0.0;
  let along = local_delta / tail * select(1.0, 0.45, forward);
  let radial_distance = (r - spark_radius) / spark_width;
  let edge_window = max(0.1, pixel_turn * 2.0);
  let window = smoothstep(0.0, edge_window, local) * smoothstep(1.0, 1.0 - edge_window, local);
  let head = select(1.0, 0.72, forward);
  let flicker = 0.5 + 0.5 * sin(cycle * (1.8 + presence * 2.5) + presence * 53.0);
  let core = exp(-along * along * 1.65 - radial_distance * radial_distance * 2.3) * window * head;
  let glow = exp(-along * along * 0.55 - radial_distance * radial_distance * 0.3) * window * head * 0.38;
  return vec2f(core, glow) * flicker * (0.55 + 0.45 * presence) * spark_scale;
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let local = input.local;
  let r = length(local);
  if (r > 1.15) { discard; }
  let radial_pixel = max(fwidth(r), 0.0003);
  let angle = atan2(local.y, local.x);
  let cycle = params.time * params.speed;
  let swirl = clamp(params.swirl, 0.0, 1.0);
  let rim_control = clamp(params.rim, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let generated_seed = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 23.0;

  let open_radius = 0.82;
  let inner_r = clamp(r / open_radius, 0.0, 1.35);

  // Stable bounded swirl: uniform rotation plus periodic shear, with looping noise motion.
  let base_spin = cycle * 1.35 - floor(cycle * 1.35 / 6.2831853) * 6.2831853;
  let shear = sin(cycle * 0.57 + inner_r * 5.1) * 0.32
    + sin(cycle * 0.89 - inner_r * 7.4) * 0.15;
  let twist = mix(1.0, 2.85, swirl);
  let spiral_radius = max(inner_r, 0.02);
  let spiral_angle = angle + log(spiral_radius + 0.045) * twist - base_spin - shear;
  let orbit = vec2f(cos(spiral_angle), sin(spiral_angle));
  let time_orbit = vec2f(cos(cycle * 0.18), sin(cycle * 0.18)) * 1.25;
  let time_orbit_fine = vec2f(cos(cycle * 0.3 + 1.7), sin(cycle * 0.3 + 1.7)) * 0.8;

  // Deep interior: turbulent spiral nebula with sharp ridged filaments and a dark void.
  let swirl_coord = orbit * (0.95 + inner_r * 1.2) + vec2f(inner_r * 1.8, 0.0) + time_orbit + generated_seed;
  let swirl_footprint = max(fwidth(swirl_coord).x, fwidth(swirl_coord).y);
  let swirl_aa = 1.0 - smoothstep(0.007, 0.032, swirl_footprint);
  let neb_a = portal_fbm01(swirl_coord * 1.15, params.seed, 101u);
  let neb_b = portal_grad01(swirl_coord * 2.05 + vec2f(5.2, 1.3), params.seed, 131u);
  let ridge_a = pow(clamp(1.0 - abs(2.0 * neb_a - 1.0), 0.0, 1.0), 4.0) * mix(0.35, 1.0, swirl_aa);
  let ridge_b = pow(clamp(1.0 - abs(2.0 * neb_b - 1.0), 0.0, 1.0), 6.0) * swirl_aa;
  let arm_warp = portal_grad01(orbit * 1.35 + vec2f(inner_r * 1.45, 0.0) + time_orbit + generated_seed, params.seed, 151u);
  let warp_strength = mix(0.55, 4.2, turbulence);
  let wave_phase_a = spiral_angle * 3.0 + arm_warp * warp_strength + 1.1;
  let wave_phase_b = spiral_angle * 6.0 - neb_b * warp_strength * 0.7 + 2.2;
  let wave_a = 0.5 + 0.5 * sin(wave_phase_a);
  let wave_b = 0.5 + 0.5 * sin(wave_phase_b);
  let wave_a_aa = 1.0 - smoothstep(0.14, 0.55, fwidth(wave_phase_a));
  let wave_b_aa = 1.0 - smoothstep(0.14, 0.55, fwidth(wave_phase_b));
  let wave_a12 = mix(0.16, pow(wave_a, 12.0), wave_a_aa);
  let wave_a28 = mix(0.105, pow(wave_a, 28.0), wave_a_aa);
  let wave_b18 = mix(0.14, pow(wave_b, 12.0), wave_b_aa);
  let dust_coord = orbit * 1.6 + vec2f(inner_r * 1.5, 0.0) + time_orbit * 0.7 + generated_seed * 0.35;
  let dust_footprint = max(fwidth(dust_coord).x, fwidth(dust_coord).y);
  let dust_aa = 1.0 - smoothstep(0.025, 0.09, dust_footprint);
  let dust = portal_val01(dust_coord, params.seed, 171u);
  let lanes = mix(0.5, smoothstep(0.32, 0.82, dust), dust_aa);
  let filaments = ridge_a * 0.58 + ridge_b * 0.42
    + wave_a12 * 0.36 + wave_a28 * 0.32
    + wave_b18 * 0.22;
  let depth_fade = 0.28 + 0.72 * smoothstep(0.08, 0.72, inner_r);
  let inner_energy = clamp(filaments * (0.28 + 0.95 * lanes) * depth_fade * mix(0.56, 1.32, swirl), 0.0, 2.0);

  // Fine star specks and stellar dust, kept large and soft enough to resolve at small sizes.
  let star_coord = local * 11.0 + vec2f(cos(base_spin), sin(base_spin)) * 0.55;
  let star_cell = vec2i(floor(star_coord));
  let star_local = fract(star_coord);
  let star_presence = portal_hash_cell(star_cell, params.seed, 201u);
  let star_center = vec2f(0.26, 0.26) + 0.48 * vec2f(
    portal_hash_cell(star_cell, params.seed, 203u),
    portal_hash_cell(star_cell, params.seed, 205u),
  );
  let star_delta = (star_local - star_center) / 0.2;
  let star_twinkle = 0.55 + 0.45 * sin(params.time * (1.4 + params.speed * 2.8) + star_presence * 43.0);
  let stars = exp(-dot(star_delta, star_delta) * 3.2) * step(0.84, star_presence) * star_twinkle;
  let embers = exp(-dot(star_delta * 1.45, star_delta * 1.45) * 3.6) * step(0.72, star_presence) * (0.3 + 0.7 * lanes) * star_twinkle;

  // Irregular blazing rim with noise-torn segments and flame tongues.
  let rim_ang = angle - base_spin * 0.55;
  let rim_axis = vec2f(cos(rim_ang), sin(rim_ang));
  let rim_noise = portal_grad01(rim_axis * 2.6 + vec2f(r * 2.1, 0.0) + time_orbit * 0.8, params.seed, 181u);
  let rim_wobble = (rim_noise - 0.5) * (0.024 + 0.034 * turbulence);
  let ring_radius = 0.875 + rim_wobble;
  let rim_half_raw = mix(0.006, 0.013, rim_control);
  let rim_half = max(rim_half_raw, radial_pixel * 0.9);
  let rim_core_scale = sqrt(rim_half_raw / rim_half);
  let rim_core_delta = (r - ring_radius) / rim_half;
  let ring_core = exp(-rim_core_delta * rim_core_delta) * rim_core_scale;
  let ring_glow = exp(-pow((r - ring_radius) / 0.048, 2.0));
  let rune_phase = angle * 22.0 - base_spin * 3.1 + rim_noise * 5.0;
  let rune_wave = 0.5 + 0.5 * sin(rune_phase);
  let rune_aa = 1.0 - smoothstep(0.12, 0.5, fwidth(rune_phase));
  let rune_nodes = mix(0.196, pow(rune_wave, 8.0), rune_aa);
  let rune_inverse = mix(0.225, pow(1.0 - rune_wave, 6.0), rune_aa);
  let arc_noise = portal_val01(rim_axis * 7.2 + vec2f(4.0, 0.0) + time_orbit_fine * 0.8, params.seed, 191u);
  let outer_arc_width_raw = 0.014;
  let outer_arc_width = max(outer_arc_width_raw, radial_pixel * 1.1);
  let outer_arc_scale = sqrt(outer_arc_width_raw / outer_arc_width);
  let arc_delta = (r - (ring_radius + 0.05 + rim_wobble * 0.65)) / outer_arc_width;
  let outer_arcs = exp(-arc_delta * arc_delta) * smoothstep(0.4, 0.78, arc_noise) * (0.55 + 0.45 * rune_nodes) * outer_arc_scale;
  let inner_arc_width_raw = 0.011;
  let inner_arc_width = max(inner_arc_width_raw, radial_pixel * 1.1);
  let inner_arc_scale = sqrt(inner_arc_width_raw / inner_arc_width);
  let inner_arc_delta = (r - (ring_radius - 0.04)) / inner_arc_width;
  let inner_arcs = exp(-inner_arc_delta * inner_arc_delta) * (0.3 + 0.7 * rune_inverse) * inner_arc_scale;

  let flame_noise = portal_val01(rim_axis * 9.4 + vec2f(r * 3.2, 0.0) + time_orbit, params.seed, 211u);
  let flame_shape = smoothstep(0.46, 0.88, flame_noise);
  let flame_extent = mix(0.02, 0.075, rim_control) * (0.3 + flame_shape);
  let flame = pow(flame_shape, 1.9) * exp(-pow((r - (ring_radius + flame_extent)) / 0.046, 2.0));
  let inner_flame = smoothstep(0.52, 0.9, portal_val01(rim_axis * 8.4 + vec2f(9.0, 0.0) + time_orbit_fine, params.seed, 217u))
    * exp(-pow((r - (ring_radius - 0.06)) / 0.04, 2.0));

  // Comet-like sparks at three scales, flying around and outward from the rim.
  let sparks_a = portal_sparks(angle, r, 11.0, 0.82, 1.07, 2.2, base_spin * 0.92, cycle, params.seed, 311u);
  let sparks_b = portal_sparks(angle, r, 19.0, 0.76, 1.14, 1.25, base_spin * 1.1, cycle, params.seed, 367u);
  let sparks_c = portal_sparks(angle, r, 33.0, 0.86, 1.14, 0.85, base_spin * 1.28, cycle, params.seed, 409u);
  let spark_core = sparks_a.x * 0.95 + sparks_b.x * 0.82 + sparks_c.x * 0.62;
  let spark_glow = sparks_a.y * 1.0 + sparks_b.y * 0.85 + sparks_c.y * 0.72;

  let outer_fade = 1.0 - smoothstep(1.03, 1.14, r);
  let halo = exp(-pow((r - ring_radius) / 0.085, 2.0)) * 0.35 * outer_fade;
  let interior_mask = 1.0 - smoothstep(open_radius - 0.006, open_radius + 0.018, r);

  let interior_alpha = interior_mask * 0.96;
  let ring_alpha = clamp(ring_core * 0.95 + outer_arcs * 0.82 + inner_arcs * 0.46 + flame * 0.7 + inner_flame * 0.34, 0.0, 1.0) * outer_fade;
  let spark_alpha = clamp(spark_core * 1.25 + spark_glow * 0.5, 0.0, 1.0) * outer_fade;
  let glow_alpha = clamp(halo * 0.52 + ring_glow * 0.28 + flame * 0.3, 0.0, 1.0) * outer_fade;
  let alpha = clamp(
    params.opacity * params.transition * max(interior_alpha, max(ring_alpha, max(spark_alpha, glow_alpha))),
    0.0,
    1.0,
  );

  let authored = params.color;
  let deep = authored * vec3f(0.016, 0.011, 0.04) + vec3f(0.001, 0.001, 0.004);
  let mid = min(authored * 1.08, vec3f(1.0));
  let hot = min(mix(authored, vec3f(1.0), 0.14) * 1.08, vec3f(1.0));
  let white_hot = mix(authored, vec3f(1.0), 0.8);

  var interior_color = mix(deep, mid, smoothstep(0.08, 0.56, inner_energy));
  interior_color = mix(interior_color, hot, smoothstep(0.56, 1.28, inner_energy));
  interior_color = mix(
    interior_color,
    white_hot,
    clamp(ridge_b * 0.38 * lanes * depth_fade + wave_a28 * 0.55 * lanes * depth_fade, 0.0, 0.86),
  );
  let core = exp(-pow(inner_r * 5.3, 2.0));
  interior_color += white_hot * core * 1.0;
  interior_color += hot * exp(-pow(inner_r * 2.8, 2.0)) * 0.24;
  interior_color += mix(authored, vec3f(1.0), 0.86) * stars * 1.4;
  interior_color += authored * embers * 0.85;

  var portal_color = mix(min(authored * 1.12, vec3f(1.0)), interior_color, interior_mask);
  portal_color = mix(portal_color, hot, clamp(ring_glow * 0.5 + flame * 0.75 + inner_flame * 0.35, 0.0, 0.9));
  portal_color = mix(portal_color, white_hot, clamp(ring_core * 0.95 + outer_arcs * 0.38 + inner_arcs * 0.3, 0.0, 0.95));
  portal_color += min(authored * 1.16, vec3f(1.0)) * (outer_arcs * 0.48 + inner_arcs * 0.32 + flame * 0.82 + inner_flame * 0.38 + halo * 0.62 + ring_glow * 0.22);
  portal_color += hot * spark_glow * 1.85;
  portal_color += white_hot * spark_core * 1.95;
  portal_color = min(portal_color, vec3f(1.0));

  let pulse = 0.94 + 0.06 * sin(cycle * (2.0 + params.speed * 2.4) + r * 9.0);
  return vec4f(portal_color * alpha * pulse, alpha);
}
