// Shared camera-relative top-down perspective for effects that move off the table plane.
// Grid coordinates remain authoritative (ADR 0002). Depth is a transient fractional radial scale
// about the table-center look-at axis: 0 is the table plane, positive values move toward the
// overhead camera. Pure module: functions only.

// Project a grid-space point at fractional depth above the table plane.
export fn effect_perspective_project(point_grid: vec2f, center_grid: vec2f, depth: f32) -> vec2f {
  return center_grid + (point_grid - center_grid) * (1.0 + depth);
}

// Apparent scale at a fractional depth above the table plane.
export fn effect_perspective_scale(depth: f32) -> f32 {
  return 1.0 + depth;
}
