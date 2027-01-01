import { procedural_curl2 } from "./curl-noise-2d.wgsl";
import { procedural_fbm3, procedural_gradient_noise, procedural_hash_u32 } from "./procedural-noise.wgsl";

// Underwater Caustics: a top-down light network of refracted-light cells, bright
// filaments, and hot nodes that multiply-light over the map so its texture shows through.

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

fn caustic_hash_cell(cell: vec2i, seed: u32, channel: u32) -> f32 {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  return f32(procedural_hash_u32(mixed)) / 4294967295.0;
}

fn caustic_fbm01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.85 * procedural_fbm3(point, seed, channel), 0.0, 1.0);
}

fn caustic_grad01(point: vec2f, seed: u32, channel: u32) -> f32 {
  return clamp(0.5 + 0.78 * procedural_gradient_noise(point, seed, channel), 0.0, 1.0);
}

// Returns (distance to nearest cell edge, distance to nearest cell corner, cell hash).
// The corner term is the gap between the third and first nearest sites, which closes
// to zero where three caustic cells meet and produces bright nodes.
fn caustic_cell(point: vec2f, seed: u32) -> vec3f {
  let cell = vec2i(floor(point));
  let local = fract(point);
  var nearest = 8.0;
  var second = 8.0;
  var third = 8.0;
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
        third = second;
        second = nearest;
        nearest = distance;
        cell_hash = caustic_hash_cell(cell + offset, seed, 419u);
      } else if (distance < second) {
        third = second;
        second = distance;
      } else if (distance < third) {
        third = distance;
      }
    }
  }
  return vec3f(sqrt(second) - sqrt(nearest), sqrt(third) - sqrt(nearest), cell_hash);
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

  // Slow evolving domain bending turns the cell web into organic wavy caustics and
  // keeps it shimmering in place without drifting away from the authored polygon.
  let warp_domain = base * 0.3 + vec2f(phase * 0.15, -phase * 0.11);
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let churn = procedural_curl2(base * 0.85 + vec2f(3.7, 8.1), phase * 0.48, params.seed);
  let domain = base + warp * mix(0.18, 0.5, turbulence) + churn * mix(0.08, 0.22, turbulence);

  let primary = caustic_cell(domain * 1.38 + vec2f(1.7, 5.3), params.seed);
  let secondary = caustic_cell(mat2x2f(0.8, -0.6, 0.6, 0.8) * domain * 1.9 + vec2f(9.4, 2.1), params.seed ^ 0x9e3779b9u);
  let activity = caustic_fbm01(base * 0.62 + vec2f(2.9, 6.2), params.seed, 79u);
  let ripple = caustic_grad01(base * 1.4 + churn * 0.6 + vec2f(4.1, 11.7), params.seed, 101u);

  let primary_width = 0.034 + 0.042 * primary.z;
  let primary_line = exp(-(primary.x * primary.x) / (primary_width * primary_width));
  let primary_glow = exp(-primary.x * 10.0) * 0.32 + exp(-primary.x * 4.0) * 0.1;
  let primary_node_width = 0.055 + 0.035 * primary.z;
  let primary_node = exp(-(primary.y * primary.y) / (primary_node_width * primary_node_width));
  let secondary_width = 0.022 + 0.03 * secondary.z;
  let secondary_line = exp(-(secondary.x * secondary.x) / (secondary_width * secondary_width));
  let secondary_glow = exp(-secondary.x * 12.0) * 0.14;
  let secondary_node_width = 0.045;
  let secondary_node = exp(-(secondary.y * secondary.y) / (secondary_node_width * secondary_node_width));

  let line_energy = 0.45 + 0.55 * smoothstep(0.08, 0.8, ripple);
  let primary_energy = primary_line * (0.55 + 0.45 * activity) * line_energy;
  let secondary_energy = secondary_line * (0.015 + 0.04 * (1.0 - activity)) * (0.5 + 0.5 * ripple);
  let crossings = primary_line * secondary_line * 0.32;
  let nodes = primary_node * (0.5 + 0.5 * activity) * 0.75 + secondary_node * 0.12 + crossings;
  let glow = primary_glow * (0.55 + 0.45 * activity) + secondary_glow * (0.4 + 0.3 * (1.0 - activity));
  let caustic = clamp(primary_energy * 1.05 + secondary_energy + nodes, 0.0, 1.0);

  let authored = params.color;
  let authored_max = max(max(authored.r, authored.g), authored.b);
  let tint = authored / max(authored_max, 0.001);
  let rich = mix(authored, tint * tint * authored_max, 0.78);
  let deep = rich * 0.24 + vec3f(0.006, 0.014, 0.028);
  let body = rich * 0.62 + vec3f(0.02, 0.04, 0.07);
  let glow_color = mix(rich, vec3f(1.0), 0.15);
  let core_color = mix(rich, vec3f(1.0), 0.45);
  let water_color = mix(deep, body, activity * 0.5 + ripple * 0.25);
  var color = mix(water_color, glow_color, clamp(glow * (0.45 + 0.8 * intensity), 0.0, 1.0));
  color = mix(color, core_color, clamp(caustic * (0.35 + 1.0 * intensity), 0.0, 1.0));
  color += core_color * caustic * caustic * intensity * 0.12;

  // Fill the authored polygon right up to its boundary with a narrow antialiased edge.
  // Cell interiors stay almost transparent so the caustic web overlays a map cleanly.
  let edge_distance = polygon_edge_distance(input.point_grid);
  let water_mask = smoothstep(0.0, 0.03, edge_distance);
  color = min(color, vec3f(1.0));

  let tint_alpha = 0.03 + 0.025 * activity;
  // Intensity drives hot filament and node energy; ambient glow and tint remain
  // present so opacity fades the complete effect uniformly instead of duplicating intensity.
  let filament_energy = glow * (0.12 + 0.22 * intensity) + caustic * (0.15 + 0.5 * intensity);
  let light_shape = clamp(tint_alpha + filament_energy, 0.0, 1.0);
  let light = clamp(params.opacity * params.transition * water_mask * light_shape, 0.0, 1.0);
  // Multiply-light blend: result = dst * (1 + boost), so the map texture shows through
  // the caustic light instead of being covered by an overlay.
  let boost = min(color * light * 6.0, vec3f(3.0));
  return vec4f(boost, light);
}
