// Adapted from the vgpu registry primitive `primitive:curl-noise` (MIT, Copyright (c) 2025 Vercel, Inc.),
// used by `example:curl-smoke` and `example:reef`.
// In 2D the curl of a scalar potential is divergence-free, so embers swirl without bunching up.
// Pure module: functions only.

import { procedural_gradient_noise } from "./procedural-noise.wgsl";

const CURL_2D_DRIFT = vec2f(0.31, -0.27);

// Velocity of a divergence-free 2D flow field; `point` sets the eddy size and `time` moves the field.
export fn procedural_curl2(point: vec2f, time: f32, seed: u32) -> vec2f {
  let p = point + time * CURL_2D_DRIFT;
  let epsilon = 0.15;
  let potential_x0 = procedural_gradient_noise(p + vec2f(epsilon, 0.0), seed, 201u);
  let potential_x1 = procedural_gradient_noise(p - vec2f(epsilon, 0.0), seed, 201u);
  let potential_y0 = procedural_gradient_noise(p + vec2f(0.0, epsilon), seed, 203u);
  let potential_y1 = procedural_gradient_noise(p - vec2f(0.0, epsilon), seed, 203u);
  let dx = (potential_y0 - potential_y1) / (2.0 * epsilon);
  let dy = (potential_x0 - potential_x1) / (2.0 * epsilon);
  return vec2f(dx, -dy);
}
