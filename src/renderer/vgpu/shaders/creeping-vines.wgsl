import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32, procedural_value_noise } from "./procedural-noise.wgsl";

// Creeping Vines: a fixed top-down polygon overgrowth of warped vine networks, fine tendrils,
// mossy ground cover, and layered fluttering leaves that reveal as growth increases.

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
  growth: f32,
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

struct LeafSample {
  mask: f32,
  midrib: f32,
  side_veins: f32,
  u: f32,
  v: f32,
  cross: f32,
  tone: f32,
  light_side: f32,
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

fn vine_hash_cell(cell: vec2i, seed: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

fn vine_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn vine_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

fn vine_val01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.9 * procedural_value_noise(point, seed, channel), 0.0, 1.0);
}

// Returns (distance to nearest Voronoi boundary, hash of the owning cell).
fn vine_plate(point: vec2f, seed: u32) -> vec2f {
  let cell = vec2i(floor(point));
  let local = fract(point);
  var nearest = 8.0;
  var second = 8.0;
  var plate_hash = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2i(x, y);
      let jitter = vec2f(
        vine_hash_cell(cell + offset, seed, 401u),
        vine_hash_cell(cell + offset, seed, 409u),
      );
      let delta = vec2f(offset) + jitter - local;
      let distance = dot(delta, delta);
      if (distance < nearest) {
        second = nearest;
        nearest = distance;
        plate_hash = vine_hash_cell(cell + offset, seed, 419u);
      } else if (distance < second) {
        second = distance;
      }
    }
  }
  return vec2f(sqrt(second) - sqrt(nearest), plate_hash);
}

fn vine_leaf(
  point: vec2f,
  cell_size: f32,
  offset: vec2f,
  phase: f32,
  seed: u32,
  channel: u32,
) -> LeafSample {
  let coord = point / cell_size + offset;
  let cell = vec2i(floor(coord));
  let local = fract(coord) - 0.5;
  let h1 = vine_hash_cell(cell, seed, channel);
  let h2 = vine_hash_cell(cell, seed, channel + 2u);
  let h3 = vine_hash_cell(cell, seed, channel + 4u);
  let center = (vec2f(h1, h2) - 0.5) * 0.14;
  let delta = local - center;
  let angle = h3 * 6.2831853 + sin(phase * (1.2 + 1.1 * h1) + h2 * 6.2831853) * 0.18;
  let dir = vec2f(cos(angle), sin(angle));
  let perp = vec2f(-dir.y, dir.x);
  let leaf_len = 0.25 + 0.12 * h2;
  let leaf_wid = 0.14 + 0.07 * h1;
  let flutter = 0.8 + 0.2 * sin(phase * (1.7 + 1.4 * h3) + h1 * 6.2831853);
  let u = dot(delta, dir) / leaf_len;
  let v = dot(delta, perp) / (leaf_wid * flutter);
  let abs_u = abs(u);
  let tip_mask = 1.0 - smoothstep(0.92, 1.0, abs_u);
  let half_width = pow(max(1.0 - abs_u * abs_u, 0.0), 0.62);
  let body = (1.0 - smoothstep(half_width * 0.82, max(half_width, 0.001), abs(v))) * tip_mask;
  let presence = step(0.4, h1);
  let mask = body * presence;
  let midrib = (1.0 - smoothstep(0.0, 0.15, abs(v))) * mask * (1.0 - smoothstep(0.7, 1.0, abs_u));
  let side_veins = pow(0.5 + 0.5 * sin(abs_u * 13.0 - abs(v) * 4.0 + h3 * 5.0), 7.0)
    * mask * (1.0 - smoothstep(0.78, 0.98, abs_u));
  let cross = select(1.0, clamp(abs(v) / max(half_width, 0.001), 0.0, 1.0), half_width > 0.001);
  let light_side = clamp(v * dot(perp, vec2f(-0.55, -0.835)), -1.0, 1.0);
  return LeafSample(mask, midrib, side_veins, u, v, cross, 0.55 + 0.65 * h2 * mix(0.84, 1.08, h3), light_side);
}

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.transition <= 0.0) { discard; }
  let scale = max(params.pool_scale, 0.05);
  let growth = clamp(params.growth, 0.0, 1.0);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let phase = params.time * params.speed;
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.52;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base + warp * mix(0.07, 0.26, turbulence);

  // Plants stay rooted in place while curl sway and leaf flutter move in place.
  let sway = procedural_curl2(warped * 0.72 + vec2f(3.7, 8.1), phase * 0.25, params.seed);
  let domain = warped + sway * mix(0.035, 0.12, turbulence);

  // Growth reveals seeded patches of overgrowth without resetting or moving the pattern.
  let growth_field = vine_fbm01(warped * 0.5 + vec2f(4.7, 9.1), params.seed, 61u);
  let growth_threshold = mix(0.86, 0.02, growth);
  let growth_mask = smoothstep(growth_threshold - 0.085, growth_threshold + 0.085, growth_field);

  // Thick woody main stems.
  let primary = vine_plate(domain * 0.62 + vec2f(1.7, 5.3), params.seed);
  let stem_width = 0.058 + 0.038 * vine_grad01(domain * 1.05 + vec2f(5.0, 11.0), params.seed, 71u);
  let edge_noise = vine_val01(domain * 0.95 + vec2f(9.0, 2.0), params.seed, 79u);
  let stem_gate = smoothstep(0.08, 0.38, edge_noise);
  let stem_mask = (1.0 - smoothstep(stem_width * 0.55, stem_width, primary.x)) * stem_gate;
  let stem_core = 1.0 - smoothstep(0.0, stem_width, primary.x);
  let stem_shadow = (1.0 - smoothstep(stem_width, stem_width * 3.0, primary.x)) * stem_gate;

  // Fine secondary tendrils.
  let secondary = vine_plate(domain * 1.62 + vec2f(7.3, 2.1), params.seed ^ 0x9e3779b9u);
  let tendril_activity = vine_val01(domain * 0.9 + vec2f(13.0, 4.0), params.seed, 83u);
  let tendril_width = 0.016 + 0.013 * vine_val01(domain * 2.1 + vec2f(2.0, 7.0), params.seed, 89u);
  let tendril_gate = smoothstep(0.4, 0.68, tendril_activity);
  let tendril_mask = (1.0 - smoothstep(tendril_width * 0.5, tendril_width, secondary.x)) * tendril_gate;
  let tendril_shadow = (1.0 - smoothstep(tendril_width, tendril_width * 4.0, secondary.x)) * tendril_gate;

  // Two layered leaf populations: broad mature leaves and smaller young growth near vines.
  let big_leaf = vine_leaf(domain, 0.58, vec2f(11.3, 4.7), phase, params.seed, 501u);
  let small_leaf = vine_leaf(domain + vec2f(2.7, 8.9), 0.38, vec2f(3.7, 9.4), phase * 1.15, params.seed, 531u);
  let near_main = 1.0 - smoothstep(stem_width * 3.5, stem_width * 11.0, primary.x);
  let near_tendril = (1.0 - smoothstep(tendril_width * 4.0, tendril_width * 12.0, secondary.x)) * tendril_gate;
  let leaf_gate = max(near_main, near_tendril * 0.82);
  let big_leaf_mask = big_leaf.mask * leaf_gate;
  let small_leaf_mask = small_leaf.mask * leaf_gate;

  // Mossy ground cover with speckled clover texture.
  let moss_noise = vine_grad01(domain * 0.72 + vec2f(6.0, 15.0), params.seed, 211u);
  let moss_fine = vine_val01(domain * 5.6 + vec2f(3.0, 8.0), params.seed, 223u);
  let clover = vine_val01(domain * 9.0 + vec2f(14.0, 2.0), params.seed, 227u);
  let moss_mask = mix(0.78, 1.0, smoothstep(0.3, 0.7, moss_noise * 0.65 + moss_fine * 0.35));

  // Fixed wavy mossy edge matching the authored polygon.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let shore_width = clamp(scale * 0.28, 0.18, 1.1);
  let shore_inset = shore_width * 0.3;
  let shore_noise = vine_val01(warped * 0.55 + vec2f(3.2, 7.9), params.seed, 229u) * 0.8
    + vine_val01(warped * 1.3 + vec2f(11.2, 2.6), params.seed, 233u) * 0.2 - 0.5;
  let shore_boundary = edge_distance - shore_inset + shore_noise * shore_width * mix(0.55, 1.25, turbulence);
  let edge_mask = smoothstep(0.0, shore_width * 0.34, shore_boundary);

  let authored = params.color;
  let max_authored = max(max(authored.r, authored.g), authored.b);
  let tint = authored / max(max_authored, 0.001);
  let leaf_tint = tint * tint;
  let stem_tint = mix(tint, tint * tint, 0.8);
  let leaf_dark = leaf_tint * 0.045 + vec3f(0.003, 0.006, 0.002);
  let leaf_mid = leaf_tint * 0.16 + vec3f(0.004, 0.008, 0.003);
  let leaf_bright = leaf_tint * 0.4 + vec3f(0.008, 0.016, 0.005);
  let leaf_highlight = mix(leaf_tint * 0.62 + vec3f(0.03, 0.055, 0.012), vec3f(1.0), 0.09);
  let stem_dark = stem_tint * 0.035 + vec3f(0.008, 0.008, 0.004);
  let stem_mid = stem_tint * 0.065 + vec3f(0.018, 0.016, 0.008) + vec3f(0.006, 0.004, 0.002);
  let stem_light = stem_tint * 0.17 + vec3f(0.032, 0.03, 0.012) + vec3f(0.012, 0.008, 0.003);
  let bark = vine_val01(domain * 4.2 + vec2f(1.0, 6.0), params.seed, 239u);

  let stem_tone = smoothstep(0.18, 0.9, stem_core);
  var stem_color = mix(mix(stem_dark, stem_mid, primary.y), mix(stem_mid, stem_light, 0.42), stem_tone);
  stem_color *= 0.8 + 0.4 * bark;
  let tendril_color = mix(stem_dark, stem_mid, 0.45);

  let big_tone = clamp(big_leaf.tone * 0.78 + 0.08, 0.0, 1.25);
  var big_leaf_color = mix(leaf_dark, leaf_mid, smoothstep(0.0, 0.58, big_tone));
  big_leaf_color = mix(big_leaf_color, leaf_bright, smoothstep(0.58, 1.18, big_tone));
  big_leaf_color *= mix(1.06, 0.62, smoothstep(0.68, 1.0, big_leaf.cross));
  big_leaf_color *= 1.0 + 0.18 * big_leaf.light_side;
  big_leaf_color = mix(big_leaf_color, leaf_highlight, big_leaf.midrib * 0.58 + big_leaf.side_veins * 0.16);

  let small_tone = clamp(small_leaf.tone * 0.84 + 0.16, 0.0, 1.3);
  var small_leaf_color = mix(leaf_dark, leaf_mid, smoothstep(0.0, 0.5, small_tone));
  small_leaf_color = mix(small_leaf_color, leaf_bright, smoothstep(0.5, 1.12, small_tone));
  small_leaf_color *= mix(1.08, 0.64, smoothstep(0.68, 1.0, small_leaf.cross));
  small_leaf_color *= 1.0 + 0.16 * small_leaf.light_side;
  small_leaf_color = mix(small_leaf_color, leaf_highlight, small_leaf.midrib * 0.52 + small_leaf.side_veins * 0.15);

  // Ground moss carpet is translucent so the map remains readable through the effect.
  let moss_tint = leaf_tint;
  let moss_base = moss_tint * 0.02 + vec3f(0.004, 0.009, 0.003);
  let moss_mid = moss_tint * 0.06 + vec3f(0.009, 0.016, 0.005);
  let moss_color = mix(moss_base, moss_mid, 0.3 + 0.7 * (moss_noise * 0.6 + moss_fine * 0.4));
  let moss_fleck_color = moss_tint * 0.16 + vec3f(0.012, 0.022, 0.006);
  let moss_final = mix(moss_color, moss_fleck_color, smoothstep(0.72, 0.9, clover) * 0.42);
  let moss_alpha = clamp(moss_mask * growth_mask * mix(0.18, 0.34, growth), 0.0, 0.4);
  var color = moss_final;
  var coverage = moss_alpha;

  // Contact shadows around the plant network.
  let shadow = clamp((stem_shadow * 0.34 + tendril_shadow * 0.16) * growth_mask, 0.0, 0.52) * edge_mask;
  color = mix(color, vec3f(0.002, 0.006, 0.002), shadow);
  coverage = max(coverage, shadow);

  let tendril_alpha = clamp(tendril_mask * growth_mask * edge_mask * 0.92, 0.0, 1.0);
  color = mix(color, tendril_color, tendril_alpha);
  coverage = max(coverage, tendril_alpha);

  let stem_alpha = clamp(stem_mask * growth_mask * edge_mask, 0.0, 1.0);
  color = mix(color, stem_color, stem_alpha);
  coverage = max(coverage, stem_alpha);

  let big_leaf_alpha = clamp(big_leaf_mask * growth_mask * edge_mask, 0.0, 1.0);
  color = mix(color, big_leaf_color, big_leaf_alpha);
  coverage = max(coverage, big_leaf_alpha);

  let small_leaf_alpha = clamp(small_leaf_mask * growth_mask * edge_mask, 0.0, 1.0);
  color = mix(color, small_leaf_color, small_leaf_alpha);
  coverage = max(coverage, small_leaf_alpha);

  // A few dew glints on leaves.
  let dew_coord = domain * 7.0 + vec2f(1.3, 4.9);
  let dew_cell = vec2i(floor(dew_coord));
  let dew_presence = vine_hash_cell(dew_cell, params.seed, 601u);
  let dew_local = fract(dew_coord) - 0.5;
  let dew_twinkle = pow(max(0.0, sin(fract(vine_hash_cell(dew_cell, params.seed, 603u) + params.time * params.speed * 0.45) * 6.2831853)), 8.0);
  let dew = exp(-dot(dew_local, dew_local) * 90.0) * step(0.84, dew_presence) * dew_twinkle * max(big_leaf_mask, small_leaf_mask);
  color += mix(authored, vec3f(1.0), 0.75) * dew * 0.85;
  coverage = max(coverage, clamp(dew, 0.0, 1.0));

  color = min(color, vec3f(1.0));
  let alpha = clamp(params.opacity * params.transition * coverage, 0.0, 1.0);
  return vec4f(color * alpha, alpha);
}
