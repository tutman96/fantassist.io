# ADR 0013: Remote MCP Server With Passkey OAuth

## Status

Accepted.

## Context

Fantassist Cloud stores campaign snapshots in Vercel Blob. AI harnesses such as Claude, ChatGPT, and OpenCode can connect to remote Model Context Protocol (MCP) servers over Streamable HTTP. We want them to authenticate through Fantassist's existing passkey accounts rather than static API keys, and we want scene-editing tools to build on the same authorization boundary.

The current MCP capabilities cover campaign listing, scene previews (player and DM/debug overlays), scene creation, image ingestion/library reuse, asset transforms/visibility/removal, fog/clear-fog polygons, light-blocking walls, lights, atmospheric effects, named/stable geometry identifiers, layer rename/visibility/reordering, scene environment controls (grid color/opacity and ambient light, see ADR 0015), and atomic batch scene operations. Remaining scene configuration controls (grid scale/offset, table bounds, scene rename/duplicate/delete, full editor parity) remain backlog on the same authorization boundary.

## Decision

### MCP endpoint

`/api/mcp` is handled with `mcp-handler` (`createMcpHandler` + `withMcpAuth`). The handler serves the current stateless MCP specification and falls back to stateless 2025-era Streamable HTTP through the same endpoint. `withMcpAuth` verifies bearer tokens and returns RFC 9728-compliant `401`/`403` challenges pointing at `/.well-known/oauth-protected-resource`. The endpoint requires `campaigns:read`; write tools additionally require `campaigns:write` and return a clear scope error when the token lacks it. The server advertises two scopes: `campaigns:read` (list, inspect, preview) and `campaigns:write` (create scenes, upload scene images, edit asset transforms, and edit fog, walls, lights, and effects). Requesting `campaigns:write` implies `campaigns:read`. The geometry tools intentionally reuse `campaigns:write` rather than introducing a new scope.

`list_campaigns` returns campaign IDs, names, scene counts, scene names/keys/versions, and update timestamps for cloud-synced campaigns belonging to the token's user.

`get_scene_preview` renders a cloud-synced scene through the shared headless output renderer (the same render plan, vgpu executor, and WGSL shaders as the editor/table/headless CLI) and returns the PNG as MCP image content plus a small JSON metadata text block. It accepts `sceneKey`, an optional `resolution` (`WIDTHxHEIGHT`, default `1920x1080`, max `3840x2160`), and an optional `showGrid` boolean. When `showGrid` is omitted, the scene's table grid setting is used. Cloud scene protobuf bytes, asset-visibility metadata, and referenced image assets are fetched from the user's Blob storage; image assets are decoded to RGBA textures server-side and video/non-image assets fall back to the deterministic placeholder texture. The tool reads `ctx.http.authInfo.extra.userId`, which is populated only from a verified Fantassist OAuth access token.

`get_scene` returns the scene version, table settings (including `gridUnitFeet: 5` and the default visible `table.bounds`), layers, asset details, fog/clear-fog polygons, walls, lights (grid distances plus derived feet radii), and effects with their ids/indexes, vertices, and parameters. Layers and the `assets` array are returned in visual top-to-bottom order (topmost first, matching the editor sidebar); in an asset layer the last V1 map entry renders on top and is listed first.

`create_scene` creates a blank V1 scene (version 0) in a cloud-synced campaign using the same blank-scene shape as the editor and appends it to the campaign manifest.

`add_scene_asset` accepts exactly one of `imageBase64` (raw base64 or data URL, capped at 3 MB to stay within serverless request limits) or `imageUrl` (public HTTPS URL, SSRF-checked by DNS resolution, capped at 20 MB). Images are decoded/validated with sharp to determine real dimensions and format, uploaded to the campaign asset prefix, and inserted into an asset layer (the scene's first asset layer or a newly created one). Transforms use table grid units: `x`/`y` are the top-left corner of the unrotated image, `width`/`height` are grid-unit dimensions, and `rotation` is clockwise degrees around the image center. Omitted position centers the image on the visible table; omitted size fits about half the table height and at most 60% of table width while preserving pixel aspect ratio. Asset names are stored on the cloud manifest's asset entry and restored as local file names during pull.

`update_scene_asset` changes any provided subset of `x`, `y`, `width`, `height`, `rotation`, and `visible` for an existing asset, preserving all other values. Visibility changes update `assetVisibility` metadata and advance the scene version so open editors and browser sync observe hide/show; transform and visibility can be updated together or independently. `remove_scene_asset` permanently removes an asset from its asset layer, removes its manifest asset entry (so stale-blob cleanup deletes the cloud media file), drops its visibility entry, advances the scene version, and lets browser sync reconcile the newer scene.

#### Named geometry, layers, and batch operations

Fog/clear polygons, walls, and lights support optional `name` and stable `id` fields persisted as backward-compatible optional protobuf fields (`V1Polygon.id/name`, `V1LightSource.id/name`). Within `apply_scene_operations`, add_* operations generate UUIDs when no id is supplied and return the id/name; update/remove operations accept stable ids (polygonId/wallId/lightId, effectId for effects) with legacy indexes retained for compatibility. Individual scene-mutation tools are intentionally not registered; `apply_scene_operations` is the sole MCP scene-mutation interface (create_scene, asset upload, asset listing, upload sessions, and read/preview tools remain separate). The editor sidebar and inspectors display these names and allow renaming walls, fog polygons, and lights. To protect against an open browser tab running a pre-metadata frontend bundle, `putUserCloudScene` detects an incoming scene with zero geometry metadata while the stored scene has metadata and splices stored ids/names back by layer/collection/index.

Within `apply_scene_operations`, `update_layer` (rename/show/hide) and `move_layer` (top/bottom/above/below relative to another layer) manage layer order/visibility; the editor sidebar also documents drag/arrow-key reordering. `get_scene` returns layers and assets topmost-first to match the editor sidebar. New Effects layers are inserted beneath the lowest Fog layer so fog occludes smoke/embers/rain by default (fog-aware atmosphere without a renderer special case); move an effects layer above fog for global weather.

`apply_scene_operations` is the mandatory/sole scene-mutation tool and executes up to 500 operation objects (geometry, asset transform/visibility/removal, layers) sequentially against a staged transactional Blob store and commits once. The operations JSON Schema is exposed as an `anyOf` union of typed operation objects so clients do not see an untyped array. It supports `expectedVersion` optimistic concurrency, `dryRun` validation with provisional per-operation results, atomic rollback on failure with per-operation results in the error, optional full scene state (`includeScene`), and a 1-day `idempotencyKey` record stored outside the campaign prefix so replays return the stored summary with `replayed:true`. Asset upload operations are not part of batches; use the asset upload tools separately. The final manifest commit uses the existing `expectedUpdatedAt` conflict guard.

#### Large asset ingestion and library reuse

`add_scene_asset` accepts base64/data URL (3 MB decoded cap due platform request limits), public `imageUrl` up to 50 MB, or `reuseAssetId` from `list_campaign_assets` to place an existing campaign image in another scene without re-uploading. `list_campaign_assets` searches manifest asset entries by name/id. For large generated battlemaps, `prepare_scene_asset_upload` issues a short-lived presigned Vercel Blob `PUT` URL (up to 50 MB) plus an upload session id; clients upload raw image bytes directly with HTTP PUT and then call `complete_scene_asset_upload` with placement fields. Upload sessions live under `fantassist/users/<userId>/mcp-uploads/` for 15 minutes and are consumed on completion. `get_scene` assets expose derived `pixelsPerGrid` metadata for explicit pixel-to-grid conversion.

#### DM/debug preview overlays

`get_scene_preview` accepts `mode: "player" | "dm"`, plus `showWalls`, `showLights`, `showFogBoundaries`, and `showCoordinates`. DM mode defaults geometry overlays and grid on, renders the normal scene and composites an SVG overlay through sharp: walls amber with vertex dots, conceal-fog magenta, clear-fog cyan, lights yellow bright/dim rings, editor-only geometry dashed, named geometry labels, optional white coordinate axis labels and numbers, and a legend. Overlays are visual-only and never mutate scene geometry. DM preview uses translucent fog (`fogOpacity: 0.42`) so underlying artwork remains inspectable. Overlay text/legend/labels are converted to SVG paths with a bundled JetBrains Mono font (`vendor/fonts`) through opentype.js, avoiding missing-glyph boxes on serverless runtimes without system fonts. Heavy scenes (lights/effects) render the GPU layer at a reduced internal resolution and upscale with sharp before drawing final-resolution overlays; the MCP route allows up to 300 seconds for slow software-rendered previews. Cache keys include mode/overlay flags and pipeline version (`mcp-scene-preview-v3`).

#### Scene geometry coordinate system

All overlay geometry uses the same **normal scene grid coordinate space** as asset transforms, never preview pixel coordinates: `x` increases right, `y` increases down, and one grid unit is one 5 ft × 5 ft square at table scale 1 (the preview renderer's resolution only changes pixel density and never defines geometry coordinates). `get_scene` exposes `table.bounds` in grid units for the default visible table area and existing asset transforms so the model can align fog/walls/lights/effects to the placed map. A rectangle from `(x1,y1)` to `(x2,y2)` is documented as four vertices in order.

Geometry write tools (all behind `campaigns:write`):

- Fog: `add_fog_polygon`, `update_fog_polygon`, `remove_fog_polygon` operate on the fog layer's `fogPolygons` (`collection: "fog"`, conceal/hide map) or `fogClearPolygons` (`collection: "clear"`, reveal a hole through fog), with closed polygons of at least three grid points, optional `visibleOnTable`, and optional layer id/index.
- Walls: `add_wall`, `update_wall`, `remove_wall` manipulate `obstructionPolygons` as open polylines of at least two distinct grid points (repeat the first point to close a loop), with optional `visibleOnTable`.
- Lights: `add_light`, `update_light`, `remove_light` manipulate `lightSources` with position in grid units, `brightLightDistance <= dimLightDistance` in grid units (defaults 4/8 = 20/40 ft), and RGBA 0-255 color (white default). Results include derived feet radii.
- Effects: `add_effect`, `update_effect`, `remove_effect` manipulate an effects layer (auto-created if absent). `rain`, `embers`, and `cloud` use closed polygon areas; `wall-of-fire` uses an open polyline path. Defaults and parameter ranges match the editor (`rain` 0.1-8 density / 0.5-24 speed / 0.05-2 drop size; `embers` 0.1-6 density / 0.25-4 speed / 0.03-0.5 particle size; `cloud` coverage 0-1 / speed 0.02-2.5 / scale 0.25-12 / turbulence 0-1; `wall-of-fire` width 0.1-6 / intensity 0-1 / speed 0.5-6 / turbulence 0-1). Effect kind is immutable on update.

Each geometry mutation increments the V1 scene version, writes the protobuf scene, updates the manifest, and returns full scene state, affected indexes/ids, and scene deep links. Fog layers are auto-created when adding fog/walls/lights if absent; effects layers are auto-created when adding effects.

Write tools increment the scene version, write the new scene blob, and save the campaign manifest. Because manifest saves delete stale blobs under the campaign prefix, preview caches are invalidated automatically by edits. Asset mutations currently use last-write semantics without an `expectedVersion` precondition; the editor surfaces versions changed underneath unsaved local edits as conflicts rather than silently merging.

The MCP server `instructions` and the `add_scene_asset` tool description explicitly guide image generators toward true top-down/orthographic tabletop output. Because image generators often interpret "top-down" as a 3/4 or high-angle view, the guidance requires explicit wording such as "strict 100% orthographic top-down plan view, camera directly overhead pointing straight down, flat 2D tactical battle map / floor plan, only floors and tops visible, walls only as thin top-down footprint lines with no vertical wall faces" plus negative prompts excluding perspective, vanishing points, isometric/three-quarter/high-angle views, dioramas, cutaways, visible wall sides, and object profiles. It also tells the model to inspect the generated image for visible sides or converging lines and regenerate before uploading. Battle maps should be full-bleed, evenly lit, and designed on a 5 ft x 5 ft square grid scale (whole-square dimensions, doors/corridors/rooms/terrain aligned to 5-ft increments) while never rendering grid lines, squares, coordinates, labels, or text because Fantassist draws its own grid. When placing a map, one 5-ft square maps to one Fantassist grid unit. Tokens should be single centered subjects seen directly from above on plain backgrounds, sized for 5-ft grid occupancy (Medium 1x1, Large 2x2). Full-scene table-filling backgrounds/maps should use a 16:9 aspect ratio at 1080p minimum (1920x1080 or higher); individual assets such as tokens, props, and standalone objects should target roughly 120 pixels per 5-ft grid unit (1x1 = 120x120, 2x2 = 240x240, 3x3 = 360x360).

Tool results include deep links to the canonical Fantassist routes: `url` for scenes (`/campaigns/<campaignId>/scenes/<sceneId>`), `url` for campaigns (`/campaigns/<campaignId>`), and `campaignUrl` alongside scene links. Scene results also include an MCP `resource_link` content block pointing at the scene editor URL, and the server instructions tell the model to share the returned scene `url` as a clickable "Open in Fantassist" link after creating or editing content.

Requests with an `Origin` header must match the public Fantassist origin; missing `Origin` (typical for server-side MCP clients) is allowed.

### Editor synchronization

While a campaign is cloud-sync enabled, signed in, and the editor has an active scene, the client polls that campaign's manifest every four seconds. When the manifest lists a scene that is missing locally or has a higher version than the local V1 record, the client pulls the updated campaign scenes and assets (skipping the active scene in the bulk pull), pulls the active scene separately, reloads the scene catalog, and asks the editor to refresh its active scene. The editor guard keeps unsaved local engine revisions in conflict state instead of overwriting them, and otherwise hydrates the updated scene in place without refitting the table viewport unless the table settings changed. Polling skips ticks while a campaign sync or local scene save is in flight.

### OAuth discovery and clients

Fantassist is both the MCP resource server and the OAuth 2.1 authorization server:

- `/.well-known/oauth-protected-resource` (and the path-suffixed form) returns the protected resource metadata: resource `https://<origin>/api/mcp`, authorization server `<origin>`, and scopes `campaigns:read` and `campaigns:write`.
- `/.well-known/oauth-authorization-server` (and `/.well-known/openid-configuration`) returns authorization server metadata, including PKCE `S256`, `authorization_code` + `refresh_token` grants, and `client_id_metadata_document_supported: true`.
- Client registration supports both Client ID Metadata Documents (CIMD, preferred by current MCP clients including OpenCode) and Dynamic Client Registration (`/api/oauth/register`, RFC 7591) for older clients. CIMD documents must be HTTPS URLs with a path, must match their `client_id` exactly, and are limited to public `token_endpoint_auth_method: "none"` clients. Consent displays the CIMD host rather than its self-asserted `client_name`.
- Redirect URIs must be HTTPS or loopback HTTP; loopback ports may vary between registration and authorization requests.

### Passkey authorization and tokens

`/oauth/authorize` is a Fantassist-owned consent page. It reuses the existing passkey WebAuthn flow; if the user has no session, they can create a passkey or sign in before seeing the consent screen. The page lists the requested read and/or edit permissions and only approves or denies after explicit user action.

`POST /api/oauth/approve` requires the passkey session cookie, re-validates the authorization request, and issues a one-time authorization code stored in Vercel Blob hashed by code value with a five-minute TTL. The redirect includes `code`, `state`, and RFC 9207 `iss`.

`POST /api/oauth/token` handles authorization-code and refresh-token grants with PKCE verification. Access tokens live for one hour; refresh tokens live for thirty days and rotate on use. Raw tokens are never stored: Vercel Blob stores only SHA-256 hashes under `fantassist/oauth/...`. Registered confidential clients (when DCR requests `client_secret_post` or `client_secret_basic`) have their secret hashed the same way.

Authorization codes and refresh tokens are single-use. Tokens are audience-bound to the MCP resource URL derived from the deployment origin, so tokens from localhost, preview, and production do not cross-accept.

### Configuration and preview deployments

MCP uses the same `BLOB_READ_WRITE_TOKEN`, `FANTASSIST_AUTH_SECRET`, and optional `NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS` configuration as cloud sync. The metadata endpoints derive their origin from request/proxy headers, so preview deployments and production work over HTTPS without hardcoded URLs. Each deployment origin has its own passkey RP ID and must be tested separately.

## Consequences

- AI harnesses discover and authorize against `/api/mcp` without static credentials.
- Passkey accounts remain the only identity; users are not asked for an email or password.
- The MCP audience is the public HTTPS origin; `localhost` tokens do not work on preview/production.
- Campaign listing, player/DM scene previews, scene creation, asset ingestion/library reuse, asset-layer editing, fog/wall/light/effect geometry editing, named geometry, layer management, and atomic batch operations are exposed behind `campaigns:read` / `campaigns:write`. All scene mutations go through `apply_scene_operations`; only scene creation, media ingestion/library listing, and read/preview tools are separate.
- Scene environment controls (grid color/opacity and ambient light color/intensity) are exposed through `update_scene_environment` and `get_scene` per ADR 0015, with matching editor controls. Backlog (not yet implemented): grid scale/offset and table bounds controls, layer creation, scene rename/duplication/deletion from MCP, specialized interactive doors/windows/portcullis state, automatic wall extraction from battlemaps and `.dd2vtt` import. Wall tooling intentionally stays generic opaque polylines rather than introducing interactive door entities yet.
- Preview rendering runs the shared Node headless renderer in the API function. On Linux serverless runtimes it uses a custom Dawn loader with the bundled vgpu Mesa lavapipe software renderer archive under `vendor/lavapipe`, extracted into `/tmp` on first use, plus bundled `libdrm`/`libudev`/`libvulkan` loader libraries exposed through `LD_LIBRARY_PATH`. Cold preview requests can take several seconds while that renderer initializes; the project uses Vercel's Performance function CPU tier to reduce render time. Rendered previews are cached in the campaign's Blob prefix keyed by scene version, asset manifest, resolution, and grid visibility, so repeated requests return the stored PNG immediately and cache entries are cleared as part of the normal stale-blob cleanup when the campaign syncs.
- Token/client/code records live in Blob alongside cloud data and can be garbage-collected by TTL checks on use.
