// Adapted from the vgpu registry primitive `primitive:perlin-worley-cloud-noise`
// (MIT, Copyright (c) 2025 Vercel, Inc.) and the procedural cloud noise in
// `primitive:raymarched-cloud-layer` (MIT, Copyright (c) 2025 Vercel, Inc.).
// Perlin-Worley clouds: billowing cellular bands fill out smooth Perlin fBM, and a finer
// detail field erodes the edges into wisps. Pure module: functions only.

import { procedural_hash_u32 } from "./procedural-noise.wgsl";

fn perlinWorleyJitter(cell: vec2i, seed: u32, channel: u32) -> vec2f {
  let mixed = (bitcast<u32>(cell.x) * 0x9e3779b9u)
    ^ (bitcast<u32>(cell.y) * 0x85ebca6bu)
    ^ seed
    ^ (channel * 0xc2b2ae35u);
  let hash = procedural_hash_u32(mixed);
  return vec2f(f32(hash & 0xffffu), f32(hash >> 16u)) / 65535.0;
}

// Billow band: a smooth sum of cellular puffs at jittered feature points, following vgpu's
// perlinWorleyBand. A Gaussian sum avoids the hard Voronoi creases of a raw nearest-distance band
// when it is evaluated per pixel without a baked texture.
export fn perlinWorleyBand2(point: vec2f, seed: u32, channel: u32) -> f32 {
  let base = vec2i(floor(point));
  let local = fract(point);
  var sum = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let offset = vec2i(x, y);
      let delta = vec2f(offset) + perlinWorleyJitter(base + offset, seed, channel) - local;
      sum += exp(-dot(delta, delta) * 3.0);
    }
  }
  return clamp(sum * 0.85, 0.0, 1.0);
}

// Dilate the smooth Perlin base toward billowing cellular cells, following vgpu's perlinWorleyDilate.
export fn perlinWorleyShape2(perlin: f32, lowBand: f32, highBand: f32) -> f32 {
  let fill = clamp(lowBand * 0.45 + highBand * 0.16, 0.0, 0.8);
  return mix(clamp(perlin, 0.0, 1.0), 1.0, fill);
}

// Erode the shape threshold using a detail field, adapted from vgpu's perlinWorleyErode.
export fn perlinWorleyErode2(shape: f32, threshold: f32, detail: f32, strength: f32, softness: f32) -> f32 {
  let eroded = threshold + (detail - 0.5) * clamp(strength, 0.0, 1.0);
  let width = max(clamp(softness, 0.01, 0.5), 0.001);
  return smoothstep(eroded - width, eroded + width, shape);
}
