<h1 align="center">
  <a href="https://app.fantassist.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/icon-full-dark.png" />
      <img src="docs/icon-full-light.png" alt="Fantassist" height="260" />
    </picture>
  </a>
</h1>

<p align="center">
  A local-first virtual tabletop built for physical, in-person play.
</p>

Fantassist is a local-first web app for presenting tabletop maps on a television or secondary display. The game master edits campaigns and scenes privately, then selects the scene shown on the table. Scenes support image and video maps, fog, colored lights, effects, and obstruction walls.

Fantassist uses an engine-owned scene model and a GPU renderer powered by [**vgpu**](https://vgpu.sh). WebGPU composes scene pixels in the editor, player output, headless renderer, and background thumbnail worker.

## Features

### Campaigns and scenes

- Create, rename, search, export, and delete campaigns and scenes.
- Import and export portable `.scene` files with referenced media embedded.
- Export complete campaigns as tar archives of independently importable scenes.
- Generate versioned scene thumbnails through a serialized background WebGPU worker.
- Store campaigns, scenes, assets, metadata, and thumbnails locally in IndexedDB.

### Optional cloud sync

- Sign in with passkeys (Face ID, Touch ID, Windows Hello, or a security key) — no passwords or account names.
- New campaigns offer an opt-in cloud sync prompt; marked campaigns back up scenes and referenced media automatically to private cloud storage.
- The campaign list merges local and cloud campaigns; scenes show whether they are synced, local-only, or cloud-only, and opening a cloud-only scene downloads just that scene and its media.
- A sync status indicator appears next to the scene name in the editor while the active campaign is synced.
- Cloud sync settings are managed from a details dialog with explicit enable/disable controls and a warning before removing the cloud copy.
- Restore cloud campaigns into another browser with the same IDs, scene versions, and media.
- Unmark a campaign to remove its cloud copy; local data and existing `.scene` export remain unchanged.
- Browser sync preserves remote-created scenes/assets (for example from MCP), merges newer remote scene revisions instead of overwriting them, and only propagates local deletions for scenes/assets known from the last synchronized baseline.

### MCP integration

- Connect remote AI harnesses to `/api/mcp` using OAuth (passkey sign-in, no static API keys).
- Supports Client ID Metadata Documents (CIMD) and Dynamic Client Registration for MCP clients.
- Read tools: `list_campaigns` returns your cloud-synced campaigns and scenes; `get_scene` inspects layers, images, named/stable geometry ids, transforms, fog/walls/lights/effects, and computed pixel-per-grid metadata; `list_campaign_assets` searches reusable campaign media; `get_scene_preview` renders a player-table PNG preview (default 1920×1080, optional resolution/grid) and supports `mode:"dm"` debug overlays for walls, fog boundaries, lights, names, and optional coordinate labels.
- Editing tools (authorized with the `campaigns:write` scope): `create_scene` creates blank scenes; `add_scene_asset` accepts base64/data URL, HTTPS URL, or `reuseAssetId`; `prepare_scene_asset_upload` + `complete_scene_asset_upload` support large direct presigned uploads (up to 50 MB); `update_scene_asset` moves/resizes/rotates and hides/shows assets; `remove_scene_asset` permanently removes an asset and cloud media. All scene mutations go through `apply_scene_operations` (the sole scene-mutation tool): add/update/remove named geometry with stable ids, asset transform/visibility/removal, and layer rename/move are operation objects within an atomic batch of up to 500 operations, supporting `expectedVersion`, `dryRun`, per-op results, optional full scene state, and `idempotencyKey` replay. New effects layers default beneath fog. Scene creation, asset upload/listing, and read/preview remain separate tools. All geometry uses normal scene grid coordinates (1 unit = 5 ft, not preview pixels) and shares the existing `campaigns:write` scope. All twelve editor effect kinds are available through MCP; common aliases (for example `lava`, `lava_pool`, `lavaPool`, `water-caustics`, `caustics`, `acid`, `ice`, `vines`, `wall_of_fire`) are normalized to their canonical kinds. MCP instructions coach image generators toward strict 100% orthographic top-down tabletop images with explicit negative prompts, 5 ft x 5 ft grid-aligned battle-map scale without rendering grid lines, 16:9 1080p+ full-scene backgrounds, ~120 px per 5-ft unit for individual assets, and tool results include direct campaign/scene URLs plus `resource_link` content for navigation.
- The editor polls synced campaigns for cloud changes and reloads updated scenes and new scenes automatically.
- Connect OpenCode by adding the remote server and running the OAuth flow:

```json
{
  "mcp": {
    "servers": {
      "fantassist": {
        "type": "remote",
        "url": "https://app.fantassist.io/api/mcp"
      }
    }
  }
}
```

```bash
opencode mcp auth fantassist
```

### Map editing

- Upload and arrange image and video maps across ordered asset layers.
- Drag, resize, rotate, hide, calibrate, and grid-snap assets.
- Loop video assets in the editor and player table, with per-asset table audio controls.
- Create, rename, reorder, hide, and delete asset, fog, and effects layers.
- Draw and edit conceal-fog and clear-fog polygons.
- Draw open obstruction walls with endpoint, corner, grid-intersection, and T-junction snapping.
- Manipulate the physical table viewport independently from the editor camera.
- Undo and redo committed scene operations through one engine-owned history.

### Dynamic lighting

- Place multiple colored lights with Bright, Dim, color, and Energy controls.
- Block direct and bounced light with mathematical zero-width wall segments.
- Render fully opaque wall intersections through GPU segment tests.
- Transport diffuse wall bounce through per-light radiance cascades.
- Keep each light's cascade and reachability independent so colors cannot authorize one another across barriers.
- Use separate latency-oriented editor and higher-quality player-output profiles.

### Effects

- Author rain, cloud, wall-of-fire, and ember effects in ordered effects layers.
- Render every effect through the shared production vgpu pipeline.
- Validate effect shaders in CI and cover them with headless renderer tests.

### Table presentation

- Render a dedicated, read-only WebGPU table view in a named window.
- Select detected displays through the Window Management API where available.
- Fall back to 4K, 1080p, custom-resolution, and manually positioned windows.
- Request fullscreen on the selected display and keep the table awake with Screen Wake Lock.
- Keep editor and table scene ownership separate so navigation does not unexpectedly change player output.

The table display requires a browser with WebGPU support. Current Chromium-based browsers are recommended.

## Powered by vgpu

[vgpu](https://vgpu.sh) is the rendering foundation of Fantassist. It provides resource, shader, pipeline, target, and frame abstractions for the WebGPU renderer.

The production renderer uses vgpu for:

- `rgba16float` linear-light scene composition.
- Shared editor, table, headless, and thumbnail render passes.
- GPU fog and clear masks with feathered edges.
- Exact finite-segment obstruction tests in WGSL.
- Per-light radiance-cascade atlases merged from far to near through visibility alpha.
- Additive direct and indirect colored-light accumulation.
- Procedural rain, cloud, wall-of-fire, and ember effects.
- Linear-to-sRGB presentation.
- Pipeline prewarming and resource reuse across scene revisions.
- Native Dawn-backed rendering through `vgpu/node`.
- Dedicated-worker WebGPU rendering for cached campaign thumbnails.

The core pass sequence is:

```text
ordered asset layers
  -> fog and clear masks
  -> direct light and exact wall visibility
  -> per-light radiance cascades
  -> ordered effect layers
  -> fog and lighting composite
  -> editor diagnostics or player output
  -> display conversion
```

WGSL calculates lighting intensity, attenuation, wall visibility, bounce transport, fog masks, effects, and final scene composition. CPU responsibilities are scene-data packing and pass scheduling.

### MCP observability

`src/instrumentation.ts` registers OpenTelemetry through `mcp-handler/otel` (`@vercel/otel`). `createMcpHandler` emits one OpenTelemetry `SERVER` span per MCP request with tool name, method, client, auth status, latency, outcome, and request/response sizes; tool failures are classified with `experimental_setToolOutcome` (`unauthenticated`, `forbidden`, `not_found`, `version_conflict`, `invalid_operation`, `invalid_image`, `image_fetch_failed`, `manifest_conflict`, `internal_error`, and related codes).

On Vercel, open **Observability → MCP** to inspect tool calls, failures by reason, latency, response size, clients, and traces, or query the data with `vercel metrics vercel.rpc.duration_ms` / `vercel traces search`. Vercel only records spans when a tracing sampling rule covers `/api/mcp` in **Settings → Tracing** (use 100% sampling if you need exact counts). MCP Observability does not require Observability Plus or extra credentials.

## Architecture

```text
Next.js routes and React features
              |
              v
       immutable scene engine
        |                 |
        v                 v
 local persistence      vgpu render plan
        |                 |
        v                 v
      IndexedDB        WebGPU / WGSL
```

- `src/engine` owns immutable scene state, commands, previews, selection, snapping, and history.
- `src/renderer` owns vgpu resources, projections, render plans, media uploads, and WGSL passes.
- `src/features` owns React workflow composition and renderer lifecycle.
- `src/persistence` owns local storage and scene serialization.
- `src/cloud` owns passkey auth, cloud campaign sync, MCP OAuth, and cloud storage contracts.
- `src/components` contains application-owned shadcn primitives.
- `scripts` owns Dawn-backed headless rendering and diagnostics.
- `docs/adr` records accepted architecture and product decisions.

The editor, table, headless renderer, and campaign thumbnail worker share the production scene executor.

Scenes continue to use the existing `campaign`, `scene_2`, `asset_file`, and `settings` IndexedDB stores so data created by earlier Fantassist versions remains available. See `docs/adr/0005-v2-v1-persistence.md` for the compatibility boundary.

## Development

Fantassist requires Node.js 24 or newer and npm 11.

```bash
npm install
npm run dev
```

Run Fantassist at `http://localhost:3000`.

### Optional cloud sync configuration

Local Fantassist works without any environment variables. To enable passkey sign-in and cloud campaign sync, connect a private blob store to the deployment and configure:

```bash
# Provided automatically by an OIDC-connected Vercel Blob store
BLOB_STORE_ID=...
# VERCEL_OIDC_TOKEN and BLOB_WEBHOOK_PUBLIC_KEY are also provisioned by Vercel
# Run `vercel env pull` to load them into .env.local for local development
FANTASSIST_AUTH_SECRET=<long random string>
# Optional; defaults to private
NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS=private
```

Static-token Blob connections can still use `BLOB_READ_WRITE_TOKEN` instead of OIDC credentials.

On Vercel, MCP scene previews also need `LD_LIBRARY_PATH=/var/task/vendor/lavapipe` in Preview and Production so Linux can load the bundled Vulkan support libraries for the software renderer. Local macOS development does not need it.

See `.env.example`, `docs/adr/0012-v2-passkeys-and-cloud-blob-sync.md`, and `docs/adr/0013-v2-mcp-oauth.md`. Cloud sync is opt-in per campaign, and the UI reports when the deployment has not been configured. The MCP endpoint is `/api/mcp`; OAuth discovery is served under `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` automatically for each deployment origin.

## Validation

Run the complete validation suite:

```bash
npm run check
```

This runs ESLint, TypeScript, required WGSL validation, engine and persistence tests, native WebGPU pixel tests, and the production Next.js build.

Run the headless scene renderer:

```bash
npm run render:scene -- \
  --scene spike \
  --profile output \
  --size 640x360 \
  --out artifacts/dynamic-lighting.png
```

## Project status

Fantassist is under active development. The engine-owned editor and vgpu renderer are the current architecture.

Fantassist began as a rework of [dnd-tabletop](https://github.com/tutman96/dnd-tabletop).
