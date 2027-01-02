# ADR 0016: Live Play Mode

## Status

Accepted.

## Context

Fantassist scenes are authored ahead of a session and then shown on the player table. During play the
GM needs a small set of fast, scene-versioned controls that affect what players can perceive without
leaving for another application. ADR 0013 records specialized interactive
doors/windows/portcullis state and party vision as backlog. The table display already receives
committed scene revisions from the editor through the presentation transport, and lighting already
uses GPU obstruction segments from fog layers.

Live play controls must stay browser-local, remain compatible with the shared protobuf, keep the
editor and table in sync through normal committed revisions, and avoid reintroducing tracker,
marker-hardware, or camera functionality.

## Decision

Live play mode stores all play state in the scene protobuf: interactive obstruction openings,
editor-only player marker indicators that drive vision, and persisted explored coverage.

### Interactive obstruction openings

Obstruction polygons gain two wire-compatible optional fields:

```proto
message Polygon {
  // existing fields 1-5 unchanged
  optional ObstructionKind obstructionKind = 6;
  optional bool open = 7;
  enum ObstructionKind { WALL = 0; DOOR = 1; WINDOW = 2; PORTCULLIS = 3; }
}
```

- Absent `obstructionKind` means `wall`. Absent `open` means closed (`false`).
- `wall` always blocks light and sight. `door` and `portcullis` block light and sight when closed
  and pass both when open. `window` transmits light and sight and has no open state.
- Existing `visibleOnTable` semantics remain: hidden obstruction polygons stay editor-visible and do
  not occlude output lighting or sight.
- Opening state toggles through the normal `fog.polygon.update` engine command so it is undoable,
  increments the scene version, persists, and reaches the table through the existing revision
  channel.
- Editor guides use distinct GPU colors: walls amber, windows blue, closed doors/portcullises
  orange-red, open doors/portcullises green. The wall inspector edits kind and open state; the layer
  stack provides a one-click open/close toggle.
- MCP wall operations accept `kind` and `open`; `get_scene` exposes them on walls.

### Player marker layers and party vision

Player indicators live in ordinary ordered scene layers of a new kind in a new wire allocation
(the removed tracker/marker field 3 and enum 2 remain reserved):

```proto
message Layer {
  reserved 3;
  oneof layerType { AssetLayer assetLayer = 1; FogLayer fogLayer = 2; EffectsLayer effectsLayer = 4; MarkerLayer markerLayer = 5; }
  enum LayerType { ASSETS = 0; FOG = 1; reserved 2; EFFECTS = 3; MARKERS = 4; }
}
message MarkerLayer {
  string id = 1; string name = 3; bool visible = 4; Layer.LayerType type = 5; repeated Marker markers = 6;
  message Marker {
    string id = 1; string name = 2; Vector2d position = 3;
    optional Color color = 4; optional bool visionEnabled = 5;
    message Color { uint32 r = 1; uint32 g = 2; uint32 b = 3; }
  }
}
```

- Markers are editor-only GM indicators. They are never drawn on the player table; inventory/health
  and other integrations can extend markers later.
- Markers are assigned unique palette colors on insertion, stored in the scene for consistent
  cross-window presentation. Names, positions, colors, and vision contribution are editable and
  undoable.
- Each marker has a toggleable `visionEnabled` contribution. Absent means enabled for old/partial
  marker data. Hidden marker layers contribute nothing. Multiple contributing markers reveal the
  union of their line of sight, giving multiple simultaneous visibility targets.
- The marker layer is edited through generic layer commands and marker commands
  (`marker.insert`, `marker.update`, `marker.remove`, `marker.selection.set`), and appears in the
  layer stack with per-marker vision toggles and delete controls. The Live play tool drags markers on
  the canvas and renders them (plus vision-radius rings for contributing markers) in the editor
  profile only.

Scene-level live play state is stored on `Scene`:

```proto
message LivePlayState { bool active = 1; optional double visionRadius = 2; ExploredMask explored = 3; }
message ExploredMask { sint32 originX = 1; sint32 originY = 2; uint32 columns = 3; uint32 rows = 4; bytes cells = 5; optional uint32 cellsPerGrid = 6; }
```

- `active` enables party vision shading on the table output and editor. `visionRadius` is the shared
  line-of-sight radius in grid units (default 12 = 60 ft).
- `explored` is a persistent coverage mask in scene grid space. `cells` stores one byte per cell
  (`0` unexplored, `255` fully explored, intermediate values for antialiased edge coverage). New
  masks use 4 cells per grid unit stored in `ExploredMask.cellsPerGrid`; legacy masks without that
  field (2 cells per grid unit) are bilinearly upsampled to 4 cells per grid unit on load. Boundary
  cells are evaluated with 4×4 supersampling plus the cell center so revealed edges retain sub-cell
  coverage instead of binary stair steps. It lives in the scene protobuf rather than a sidecar store
  and travels with `.scene` exports and cloud snapshots.
- Exploration is revealed only from committed scene states: engine `publish` expands the mask when
  vision is active using the union of contributing marker origins, effective obstruction segments
  from visible fog layers, and the current radius. Previews do not persist exploration; committing a
  preview reveals once. Opening a door, moving a marker, changing radius, or toggling contribution
  updates explored coverage through the normal command/version flow.

### Rendering and composition

- A shared `vision-mask` GPU pass computes line-of-sight visibility from contributing marker positions
  using the same effective obstruction segments (closed doors block, open doors and windows pass) as
  lighting. It renders at target resolution with antialiased samples.
- The scene executor uploads contributing marker positions, all visible markers for editor glyphs,
  and the explored mask bytes into GPU storage/texture resources. Marker and explored changes update
  these resources without rebuilding render pipelines.
- The final `composite` shader applies vision shading after scene layers and grid rendering: the
  explored mask is bilinearly sampled and smoothed at the edge for antialiased coverage; currently
  visible areas render normally, explored-only areas use a dim multiplier, and hidden areas
  use a darker multiplier (`0` on player output, an editor-readable darkening in the editor profile
  so the GM can still author outside vision). Editor-only marker glyphs and vision rings are drawn in
  the same composite shader guarded by the editor profile, so player output never contains marker
  visuals.
- Editor guides, handles, and wall/fog overlays remain visible above vision shading.

### MCP

- `get_scene` returns `livePlay` (active, vision radius, explored summary) and marker layers with
  marker id/name/position/color/visionEnabled state.
- `apply_scene_operations` supports `add_marker`, `update_marker`, `remove_marker`, and
  `update_live_play` (`active`, `visionRadius`, `resetExplored`). Cloud mutations re-reveal explored
  coverage from the authoritative scene when vision is active. Marker layers can be renamed, hidden,
  or reordered through existing layer operations.
- DM preview overlays draw markers, labels, and vision rings; player previews render vision shading
  and never draw markers.

## Consequences

- Door, marker, vision, and explored state round-trips in `.scene` exports, cloud scene bytes,
  thumbnails, and MCP previews. Older bundles ignore unknown fields and may drop live-play state when
  they re-encode a scene, matching the accepted v2 extension policy.
- Toggling a door, moving a marker, or changing vision settings is a normal undoable scene edit; live
  play does not introduce a second mutation path or sidecar store.
- The table display updates when edits are committed; no new transport message type is introduced.
- Marker layers provide the extension point for future per-marker features such as health tracking
  or external integrations without changing the vision architecture.
