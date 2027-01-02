# ADR 0017: Background-Sampling Visual Effects

## Status

Accepted.

## Context

ADR 0010 establishes ordered visual effects that blend premultiplied alpha, additive,
or multiply-light contributions over lower scene layers. Some effects—heat shimmer,
refraction, chromatic/RGB separation, and similar post-process-like distortions—need to
resample the scene already composed below them. A fragment shader cannot sample the
render target it is currently writing, and MSAA render targets cannot preserve prior
contents across passes, so these effects need an explicit renderer path.

## Decision

- Effect renderer definitions may use the `procedural-background` family. Their shaders
  bind the sampled scene texture and sampler in addition to polygon storage and effect
  parameters, and their polygon geometry is tessellated from authored vertices.
- Effects layers that contain no background-sampling effects keep the existing
  single-pass render: copy the current scene target into the alternate target and draw
  every effect in the layer sequentially.
- Effects layers that contain a background-sampling effect process their effects one at
  a time in authored order. Each effect renders into the alternate target while
  sampling the current target, then the two scene targets swap. This preserves effect
  order and allows background-sampling and ordinary blend effects to mix within one
  layer without sampling the target currently being drawn.
- Background effects read the scene composed at their layer position, including lower
  layers and earlier effects in their own layer. They do not see later layers. Their
  output is masked to the authored polygon with a grid-space antialiased edge and
  blended with the normal effect opacity and transition fade.
- Displacement, masks, and wave sizes are authored in grid units so editor, table, and
  headless output profiles produce the same effect at different target resolutions.
- Background effects remain decorative visual effects: they do not create gameplay
  light, reveal fog, or alter obstruction or live-play visibility.

## Consequences

- Heat shimmer and other refraction-style effects share one background-sampling path and
  the existing proto-backed effects layer, editor controls, MCP tools, and render plan.
- Layers using background-sampling effects issue one scene copy pass per effect while
  animating; ordinary effects layers keep the cheaper single-copy pass.
- Persisted scene data stays 2D grid-space and compatible with earlier scenes; older
  clients that do not know a new effect variant simply drop that effect on re-encode.
