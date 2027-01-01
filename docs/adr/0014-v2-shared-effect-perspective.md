# ADR 0014: Shared Camera-Relative Effect Perspective

## Status

Accepted.

## Context

ADR 0002 makes grid space authoritative and defines the table camera separately from the ephemeral
editor camera. ADR 0010 adds animated effects, some of which visually move off the table plane:
rain falls toward the table and embers lift and drift above it. Those effects need a shared
understanding of which grid point the overhead camera looks at and how off-plane motion projects
back into grid space.

Authoring an independent perspective per shader makes effects disagree when combined or edited and
leaks editor pan/zoom into physical effect motion. A full 3D scene model is unnecessary: persisted
geometry, editing, selection, guides, fog, lights, and layer order stay 2D.

## Decision

All effects share one camera-relative top-down perspective derived from the physical table:

- `src/renderer/effect-perspective.ts` computes a table-center look-at point from the normalized
  table camera and display configuration.
- The shared `perspective_center` uniform field is supplied to every effect shader alongside the
  existing spatial projection fields.
- `src/renderer/vgpu/shaders/effect-perspective.wgsl` owns the projection helpers. Depth is a
  transient fraction of radial scale about `perspective_center`: `0` lies on the table plane and
  positive values are toward the overhead camera. It is not persisted scene state or a height
  coordinate.
- Rain keeps its per-particle perspective snapshot so existing drops retain their original view
  when the table moves, but snapshots the shared center. Embers project lift through the same
  center and helper instead of applying an unrelated scale curve.
- Other effects receive the same `perspective_center` field so any future off-plane motion uses the
  same coordinate space.

The perspective center depends only on the physical table and display. Editor pan and zoom change
only the 2D grid-to-target projection, not effect state or physical motion.

## Consequences

- Rain, embers, and future depth-bearing effects share one table-relative perspective and one
  projection implementation.
- Scene data remains 2D grid-space and compatible with existing persistence and editing.
- Editor and output profiles agree on effect geometry; only their 2D target mapping and quality
  policy differ.
- Adding full 3D cameras, perspective tilt, or persisted height remains out of scope.
