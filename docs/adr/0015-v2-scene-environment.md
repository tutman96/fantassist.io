# ADR 0015: Proto-Backed Scene Environment Controls

## Status

Accepted.

## Context

Fantassist's scene look is currently hardcoded in the renderer. Grid lines always blend toward the
inverted map color at fixed profile opacities (`composite.wgsl`), and the lighting composite always
uses a fixed 6% ambient baseline whenever a fog layer contains lights (`fog-composite.wgsl`). The
editor exposes only a single grid visibility toggle. ADR 0013 records grid color/opacity and ambient
darkness as missing scene configuration controls.

These settings are authored scene data, not local preferences: they should follow a scene through
editor/table windows, `.scene` export and import, cloud snapshots, and MCP previews. A v2-only
sidecar would not travel inside `.scene` files or cloud scene bytes, so this feature uses
wire-compatible protobuf fields instead. Older bundles ignore unknown fields and may drop the
environment when they re-encode a scene; that loss is accepted under the existing v2 extension
policy in `docs/v2-rebuild-plan.md`.

## Decision

### Wire schema

`Scene` gains an optional `environment = 6` field:

```proto
message SceneEnvironment { GridAppearance grid = 1; AmbientLight ambient = 2; }
message GridAppearance {
  Color color = 1;              // omitted = automatic contrast inversion
  optional double opacity = 2;  // player-table opacity, 0..1
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
message AmbientLight {
  Color color = 1;              // default white
  optional double intensity = 2; // default 0.06
  message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
}
```

Field numbers are new and do not renumber or reuse any existing allocation. `.scene` exports,
cloud scene bytes, and MCP scene reads/writes all carry these fields automatically because they
operate on the same `Scene` message.

### Defaults

Absent fields preserve existing rendering exactly:

- `grid.color` absent means auto contrast: grid lines blend toward the inverted map color, as before.
- `grid.opacity` defaults to `0.3` on the player table. Editor guides keep their existing 40% relative
  strength (`0.12` at the default).
- `ambient.color` defaults to white.
- `ambient.intensity` defaults to `0.06`, replacing the previous shader constant.

Defaults are applied at the application boundary by `projectSceneEnvironment` /
`normalizeSceneEnvironment`; missing optional fields are valid old data.

### Semantics

- **Grid**: `color` is either `null` (auto contrast) or an RGB color. When a color is chosen, grid
  lines blend toward that color weighted by `opacity * grid * profileFactor`; when auto, the blend
  target is `1 - color` as before. Outside-table editor grid dimming is unchanged.
- **Ambient light**: when a fog layer contains lights, the unlit baseline is
  `mix(luminance, base, 0.35) * intensity * linear(color)`. Setting intensity to `0` yields black
  outside lit areas. Scenes without lights keep rendering at full authored brightness. Ambient is
  therefore an adjustment to the existing lighting model, not a global darkening overlay.

### Ownership and surfaces

- `src/engine/scene-document.ts` owns the immutable domain types, defaults, and normalization;
  `SceneDocument.environment` is always present and frozen.
- `src/engine/scene-engine.ts` owns `scene.environment.update` as a committed command and preview
  command, with undo/redo history entries so slider drags create one history step.
- `src/renderer/vgpu/shaders/composite.wgsl` consumes grid color/opacity/auto; `fog-composite.wgsl`
  consumes ambient color/intensity. Both editor and output profiles share these shaders, so
  headless rendering, thumbnails, table output, and MCP previews inherit the settings.
- Selecting the display view tool shows the scene environment controls in the top-right inspector
  card (grid color/auto contrast, grid opacity, ambient intensity/color). Preview transactions keep
  drag updates responsive without persisting intermediate values.
- MCP exposes environment state in `get_scene` and accepts `update_scene_environment` through
  `apply_scene_operations` (`gridColor` accepts `null` for auto contrast).

## Consequences

- Scene appearance travels inside the existing scene protobuf, including `.scene` exports and
  cloud snapshots; no new sidecar store or manifest field is introduced.
- Older Fantassist bundles can still decode scenes with environment settings, and may drop them if
  they re-encode the scene. The loss policy matches effects layers.
- Defaults reproduce the previous rendered output for untouched scenes and legacy fixtures.
- Grid scale/offset and table bounds remain existing table camera concepts (scale/origin/display
  grid) rather than new environment fields.
