---
name: fantassist-v2
description: Project-specific guidance for maintaining Fantassist, a browser-local tabletop map builder with an engine-owned scene model and a WebGPU renderer. Use for any Fantassist feature, renderer, storage, protobuf, scene editor, table display, import/export, or migration work.
license: MIT
metadata:
  author: Fantassist
  version: "2.0.0"
---

# Fantassist

Fantassist is a client-heavy Next.js application for creating and presenting tabletop roleplay maps. The editor runs in a browser, stores data locally, and sends a scene to a second browser window for use as a physical table display.

This repository is now a single application. There is no stable/beta gateway, version cookie, or `apps/` workspace. The former beta implementation is the default and lives at the repository root.

## Project Rules

- Work on the currently selected project branch. Do not create additional feature branches unless explicitly requested.
- Ask before committing or opening a pull request.
- Preserve unrelated user changes in the working tree.
- Prefer small, direct changes over compatibility layers without a concrete need.
- Keep the app deployable to Vercel. There is no server database or required backend.
- Do not reintroduce tracker, Bluetooth, ArUco, camera, Go, C++, or marker-layer functionality.
- Keep one Next.js development server running and rely on live reload for ordinary source edits.
- Avoid screenshots unless image inspection is needed for visual correctness; otherwise hand final visual approval to the user.
- Prefer focused tests for risky boundaries over exhaustive UI unit coverage.

## Stack

- Next.js 16 App Router
- React 19 and TypeScript
- Tailwind CSS 4 with application-owned shadcn/Radix primitives
- `vgpu` and WebGPU for every scene-rendering target
- `localforage` for IndexedDB-backed browser storage
- `protobufjs` for the frozen v1 scene codec
- Node.js 24 or newer; Vercel deployment

The renderer is an implementation detail behind the scene model. Keep storage, scene mutation, import/export, and display transport independent from the rendering engine.

## Routes

- `/`: landing page and campaign observatory
- `/campaigns`: campaign list and scene management
- `/campaigns/new`: creates a campaign
- `/campaigns/[campaignId]`: campaign scene list and campaign export
- `/campaigns/[campaignId]/scenes/[sceneId]`: scene editor
- `/table`: external player/table display
- `/scenes/[campaignId]/[sceneId]`: legacy redirect to the canonical editor route

There is no `/beta` route and no version-switch API. Do not add version selection back.

## Architecture Boundaries

- `src/app` owns Next.js routes and application lifecycle.
- `src/features` owns React UI composition and renderer lifecycle.
- `src/components/ui` contains application-owned shadcn primitives.
- `src/engine` owns framework-independent scene state, commands, previews, and history. It must not import React.
- `src/renderer` owns render plans, scene composition, and GPU resources. It must not import React or IndexedDB.
- `src/persistence` owns local storage and scene serialization.
- `scripts` owns Dawn-backed headless rendering and diagnostics.
- Editor and output profiles must share render-plan and shader implementations.

React may attach a renderer to a canvas but may not compose scene pixels or mutate scene objects.

## Storage Contract

All persistent application data is browser-local. Storage names are compatibility boundaries and must not be renamed casually.

- `campaign`: JSON `{ id: string, name: string }` records, keyed by campaign ID
- `scene_2`: protobuf-encoded `Scene` bytes, keyed by `${campaignId}/${sceneId}`
- `asset_file`: `File` blobs, keyed by asset ID
- `settings`: JSON values keyed by settings names
- `fantassist_v2`: v2-only scene metadata, currently per-asset visibility
- `fantassist_v2_thumbnails`: cached campaign scene thumbnails

`src/persistence/v1/repositories.ts` wraps LocalForage and broadcasts changes through a `localStorage` event key so multiple tabs can observe updates. Preserve this behavior.

Settings currently include:

- `displayed_scene`
- `table_resolution`
- `table_size`
- `last_campaign`
- `table_display_target`

Default table settings are 3840x2160 resolution and 45 inches diagonal unless the UI presets override them. Table dimensions are derived from resolution aspect ratio and diagonal size; table units are inches.

## Scene Data Model

The schema is owned by the v2 codec in `src/persistence/v1/scene-codec.ts`. The embedded protobuf source there is the canonical wire definition; there is no `protos/` directory and no generated `ts-proto` output in the current app.

`Scene` contains:

- `id`, `name`, and monotonically increasing `version`
- `TableOptions`: grid visibility, offset, rotation, and scale
- ordered `layers`

Supported layer types:

- `AssetLayer`: map of image/video assets
- `FogLayer`: fog polygons, fog-clear polygons, obstruction polygons, and light sources
- `EffectsLayer`: ordered rain, cloud, wall-of-fire, and ember effects

Asset records contain:

- stable asset ID
- image/video type
- source pixel `size`
- editable `transform` (`x`, `y`, `rotation`, `width`, `height`)
- optional physical `calibration` (`xOffset`, `yOffset`, `ppiX`, `ppiY`)
- optional `snapToGrid`
- optional video `volume`

Fog records contain polygon vertices in scene units and light sources with position, bright/dim distances, and RGBA color. Polygons also have `visibleOnTable`, allowing editor-only construction geometry. Effects have stable IDs, grid-space geometry, and a seed plus authored rendering parameters.

`SceneExport` embeds a scene plus every referenced asset file as `{ id, payload, mediaType }`. `.scene` files are the portable compatibility format; campaign export packages multiple `.scene` files in a tar archive.

## Compatibility Requirements

- Continue reading existing `campaign`, `scene_2`, `asset_file`, and `settings` stores.
- Keep campaign IDs, scene IDs, asset IDs, layer IDs, and scene version semantics stable.
- Preserve layer order and all transform/table/fog/effect fields when loading and saving.
- Preserve protobuf field numbers and existing enum meanings. Never renumber fields.
- Keep `.scene` import/export interoperable with earlier Fantassist data.
- Reuse asset IDs from imported scene references or apply a complete, consistent remap to both scene records and embedded files.
- Increment `Scene.version` for every persisted scene mutation that should reach the table display.
- Treat absent optional protobuf fields as valid old data and apply current defaults at the application boundary.
- Do not silently convert binary scene data to lossy JSON.

The tracker and marker layer were removed intentionally. Old tracker/marker data is not an active feature and may be discarded when decoded and re-encoded under the reduced schema. Non-tracker scene data must remain round-trippable.

## Editor Behavior

The editor composes an active layer list with a WebGPU viewport. It supports:

- adding, deleting, renaming, hiding/showing, and reordering asset, fog, and effects layers
- uploading image assets and calibrating their physical scale
- selecting, dragging, resizing, rotating, deleting, and grid-snapping assets
- adding and editing fog, fog-clear, and wall polygons
- adding, moving, deleting, and configuring colored lights
- adding, selecting, editing, and deleting procedural effects
- table view reset, zoom, repositioning, resizing, and grid visibility
- undo and redo through the engine-owned history

The table display renders the current scene read-only. It restores the displayed scene and media from IndexedDB, then accepts committed scene updates from the editor over a `BroadcastChannel`.

## Display Transport

- `src/features/presentation/scene-session-channel.ts` synchronizes committed scene revisions between editor and output profiles.
- `src/features/table/table-window-channel.ts` coordinates table-window presence, focus, placement, and route changes.
- `src/features/table/table-output.tsx` owns table-window lifecycle, display configuration, and read-only rendering.

Keep transport independent from the renderer.

## WebGPU / vgpu

Every scene target executes the shared production render plan:

- editor: latency-oriented profile with interactive guides
- table output: higher-quality player profile
- headless renderer: `vgpu/node` with Dawn
- campaign thumbnails: dedicated WebGPU worker

WebGPU is browser-dependent. Keep initialization client-only, handle unavailable adapters deliberately, and avoid importing browser/GPU-only modules into server-rendered paths. Use `vgpu/mock` or pure domain tests for deterministic non-browser tests where practical.

## Verification

Use Node 24 or newer for this repository.

```bash
fnm use 24
npm install
npm run check
```

`npm run check` runs ESLint, TypeScript, required WGSL validation, engine and persistence tests, native WebGPU pixel tests, and the production build.

Render a scene headlessly with:

```bash
npm run render:scene -- \
  --scene spike \
  --profile output \
  --size 640x360 \
  --out artifacts/dynamic-lighting.png
```

After changes, inspect `git status`, `git diff --check`, and confirm no environment files or generated runtime state are staged.
