import { perlinWorleyBand2, perlinWorleyErode2, perlinWorleyShape2 } from "./perlin-worley-noise.wgsl";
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
  cloud_scale: f32,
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

@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  if (params.coverage <= 0.0 || params.transition <= 0.0) { discard; }
  let coverage = clamp(params.coverage, 0.0, 1.0);
  let scale = max(params.cloud_scale, 0.05);
  let turbulence = clamp(params.turbulence, 0.0, 1.0);
  let seed_angle = f32(procedural_hash_u32(params.seed)) / 4294967295.0 * 6.28318530718;
  let phase = params.time * params.speed;
  let drift = vec2f(cos(seed_angle), sin(seed_angle)) * phase / scale;
  let evolution = vec2f(phase * 0.34, -phase * 0.24);
  let seed_offset = vec2f(
    f32(procedural_hash_u32(params.seed ^ 0x68bc21ebu)) / 4294967295.0,
    f32(procedural_hash_u32(params.seed ^ 0x02e5be93u)) / 4294967295.0,
  ) * 37.0;
  let base = input.point_grid / scale + seed_offset;
  let warp_domain = base * 0.55 - drift * 0.35;
  let warp = vec2f(
    procedural_gradient_noise(warp_domain + vec2f(7.3, 19.1), params.seed, 17u),
    procedural_gradient_noise(warp_domain + vec2f(31.7, 5.9), params.seed, 47u),
  );
  let warped = base - drift + warp * mix(0.15, 0.5, turbulence);

  // Perlin-Worley cloud shape: smooth Perlin fBM filled out by billowing Worley bands.
  let perlin = 0.5 + 0.5 * procedural_fbm3(warped * 0.58 + evolution * 0.4, params.seed, 79u);
  let low_billow = perlinWorleyBand2(warped * 1.15 + vec2f(11.3, 4.7) + evolution, params.seed, 101u);
  let high_billow = perlinWorleyBand2(warped * 2.25 + vec2f(3.9, 17.3) + evolution * 1.7 - drift * 0.3, params.seed, 137u);
  let shape = perlinWorleyShape2(perlin, low_billow, high_billow);
  let threshold = mix(0.96, 0.61, coverage);

  // Wispy detail erosion at the cloud/fog boundary.
  let detail_domain = warped * vec2f(4.6, 4.2) + vec2f(5.7, 11.3) + evolution * 2.3 - drift * 0.55;
  let detail_perlin = 0.5 + 0.5 * procedural_gradient_noise(detail_domain * 1.15 + vec2f(2.1, 9.4), params.seed, 211u);
  let detail_band = perlinWorleyBand2(detail_domain, params.seed, 181u);
  let detail = clamp(detail_perlin * 0.45 + detail_band * 0.55, 0.0, 1.0);
  let density = perlinWorleyErode2(
    shape,
    threshold,
    detail,
    mix(0.06, 0.2, turbulence),
    mix(0.24, 0.1, turbulence),
  );

  // Soft density-based lighting: lit billow edges, slightly shaded dense cores.
  let thickness = smoothstep(threshold, threshold + 0.28, shape);
  let billow_light = smoothstep(0.42, 0.85, shape);
  let shading = (0.8 + 0.32 * billow_light) * mix(1.04, 0.9, thickness) * mix(0.94, 1.06, detail);

  let edge_width = clamp(scale * 0.3, 0.2, 1.1);
  let edge = smoothstep(0.0, edge_width, polygon_edge_distance(input.point_grid));
  let alpha = clamp(params.opacity * params.transition * density * edge, 0.0, 1.0);
  let color_phase = clamp(shape * 0.58 + detail * 0.42, 0.0, 1.0);
  let authored_hsv = rgb_to_hsv(params.color);
  let cloud_color = hsv_to_rgb(vec3f(
    fract(authored_hsv.x + mix(-0.035, 0.045, color_phase)),
    clamp(authored_hsv.y * mix(1.08, 0.88, color_phase), 0.0, 1.0),
    clamp(authored_hsv.z * mix(0.7, 1.18, color_phase), 0.0, 1.0),
  ));
  let lit_color = min(cloud_color * shading, vec3f(1.0));
  return vec4f(lit_color * alpha, alpha);
}
