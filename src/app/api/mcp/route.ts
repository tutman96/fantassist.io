import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, experimental_setToolOutcome, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { z } from "zod";

import { DEFAULT_PREVIEW_RESOLUTION } from "@/cloud/contracts";
import { campaignDeepLink, sceneDeepLink } from "@/cloud/links";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { CloudManifestConflictError, listUserCloudCampaigns } from "@/cloud/server/campaigns";
import { CloudNotConfiguredError } from "@/cloud/server/config";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE, verifyMcpAccessToken } from "@/cloud/server/oauth";
import {
  addCloudSceneAsset,
  addCloudSceneAssetFromLibrary,
  createCloudScene,
  deleteCloudScene,
  duplicateCloudScene,
  getCloudSceneState,
  listCloudCampaignAssets,
  resolveToolImage,
} from "@/cloud/server/scene-editing";
import {
  completeCloudSceneAssetUpload,
  prepareCloudSceneAssetUpload,
} from "@/cloud/server/scene-upload";
import {
  applyCloudSceneOperations,
  EFFECT_KIND_INPUTS,
  SceneOperationError,
} from "@/cloud/server/scene-overlays";
import { renderCloudScenePreview } from "@/cloud/server/scene-preview";

export const runtime = "nodejs";
export const maxDuration = 300;

const SERVER_INSTRUCTIONS = [
  "Fantassist is a virtual tabletop. Campaigns contain scenes rendered onto a physical player table. All scene geometry uses normal scene grid coordinates — NOT preview pixel coordinates: x increases right, y increases down, and 1 grid unit = one 5 ft × 5 ft square at table scale 1. Asset transforms and fog/wall/light/effect vertices all share this same scene coordinate space. Use `get_scene` to read `table.bounds` (the default visible table area in grid units), existing asset transforms, and existing overlay indexes before placing geometry; align fog, walls, lights, and effects to the placed map's coordinates.",
  "Asset transforms: x and y are the top-left corner of the image's unrotated bounding box in grid units; width and height are in grid units; rotation is clockwise degrees around the image center. Keep the width:height ratio equal to the image's pixel aspect ratio to avoid stretching. Asset layers and the assets list in get_scene are ordered visually top-to-bottom (topmost first, matching the editor sidebar): within one asset layer, later-created assets render on top and therefore appear earlier in the list. Use apply_scene_operations with op 'update_scene_asset' and visible:false/true to hide/show an asset alongside optional transform changes (hidden assets remain in the layer but are skipped on the player table and preview); use op 'remove_scene_asset' to permanently remove an asset from the scene and delete its cloud file. Do not remove an asset when the user only wants to hide something.",
  "Typical workflow: list_campaigns -> get_scene -> optionally generate/upload an image -> add_scene_asset, reuse an existing campaign asset, or create_scene -> apply_scene_operations (always the tool for scene mutations: placement/visibility/removal, fog/walls/lights/effects, layers) -> get_scene_preview to inspect the result. Use sceneKey values exactly as returned by list_campaigns, get_scene, or create_scene. apply_scene_operations returns updated ids/indexes, and get_scene_preview reflects the changes (use showGrid:false to see atmosphere clearly).",
  "Batch orchestration — MANDATORY: always use apply_scene_operations for every scene mutation, even for a single operation (one wall, one fog polygon, one light, one effect, one asset transform/visibility/removal, one layer rename/move). Individual scene-mutation tools are intentionally not exposed; apply_scene_operations is the sole scene-mutation interface (up to 500 operations per call). Group related edits into one batch rather than making multiple calls. Pass expectedVersion from get_scene for optimistic concurrency, use dryRun:true when you want validation first, includeScene:true only when you need full scene state, and use a unique idempotencyKey so retries return the original result with replayed:true instead of applying twice. Operations run sequentially and see earlier operations' changes; if any operation fails nothing is committed and the error includes per-operation results so far.",
  "Scene geometry conventions: a rectangle from (x1,y1) to (x2,y2) uses vertices [{x:x1,y:y1},{x:x2,y:y1},{x:x2,y:y2},{x:x1,y:y2}]. `fog` polygons conceal/hide the map on the player table; `clear` polygons punch revealed holes through fog. Walls are open or closed polylines that block light and can frame rooms, partitions, counters, or other opaque boundaries (at least 2 vertices; repeat the first point at the end to close a loop). Wall operations also support `kind` (wall, door, window, portcullis) for live play: walls always block light, doors and portcullises block light when closed and pass light when `open:true`, and windows transmit light. `visibleOnTable:false` keeps a fog/clear polygon or wall editor-only instead of showing it on the player table; default is true. Lights have a position in grid units and bright/dim radii in grid units (brightLightDistance <= dimLightDistance; one grid unit = 5 ft, so 20 ft = 4 units), with RGBA 0-255 color. Rain, embers, fireflies, cloud, acid-pool, lava-pool, ice-field, creeping-vines, underwater-caustics, heat-shimmer, rgb-shift, spider-webs, and vortex effects use polygon areas; portal uses a position and circular radius; wall-of-fire and arc-lightning use an open polyline path (no implicit closing segment). The 'rain' effect is a general precipitation effect: use kind 'snow' (aliases snowfall/snow-fall/blizzard), sleet, freezing-rain, hail, hailstorm, drizzle, downpour, storm, rainfall, or precipitation for weather; these normalize to rain with matching color, opacity, density, speed, and dropSize presets, which you can override per effect. Heat Shimmer distorts the composed map inside its polygon; keep it above the assets, effects, or fog it should distort (background effects sample everything rendered below their position in the layer stack; within an effects layer, later index renders on top). It is useful for hot desert air, forge heat, steam vents, and mirage-like waves. RGB Shift separates the red and blue channels of the composed map inside its polygon like a glitchy chromatic fault, with abrupt horizontal scanline bands, vertical columns, rectangular blocks, and occasional horizontal or vertical tears; keep its effects layer above the content it should shift. Spider Webs renders ONLY from vertices[0], the first vertex of its polygon; the remaining vertices only bound the fan/polygon, and the web expands inward between the two edges adjacent to vertices[0]. Always place the desired anchor corner first; add another spider-webs effect with its own first vertex for each additional corner. Effect kind aliases are normalized (for example snow/snowfall/blizzard -> rain, heat-haze/heat-distortion/mirage -> heat-shimmer, chromatic-aberration/chromatic-shift/rgb-split/prism -> rgb-shift, lightning/electric-arc/thunder/chain-lightning -> arc-lightning, spider-web/cobweb/webbing -> spider-webs, lava/lava_pool/lavaPool/magma -> lava-pool, water-caustics/caustics -> underwater-caustics, acid -> acid-pool, ice -> ice-field, vines -> creeping-vines, fire-wall/wall_of_fire/wallOfFire -> wall-of-fire, firefly/fire-flies -> fireflies). Colors are integer RGB/RGBA channels 0-255.",
  "Named geometry and stable ids: fog polygons, walls, lights, and markers support optional `name` (shown in the editor sidebar/inspector) and stable `id`. Within apply_scene_operations, add_* operations generate an id when omitted and return it; update/remove operations accept the stable id (polygonId/wallId/lightId, effectId for effects, markerId for markers) or legacy index. Prefer stable ids in follow-up batches, especially after reordering. get_scene lists layers and assets topmost-first matching the editor sidebar.",
  "Live play: scenes can include marker layers containing editor-only player indicators. Markers are never rendered on the player table; they have unique colors, positions in grid units, optional names, and a `visionEnabled` toggle. When `livePlay.active` is true, markers in visible marker layers with `visionEnabled:true` reveal line of sight up to `livePlay.visionRadius` grid units (60 ft default = 12 units) through walls and closed doors; open doors and windows transmit sight; explored areas are persisted in `scene.livePlay.explored` and remain dimly visible after markers move. Use apply_scene_operations with add_marker, update_marker, remove_marker, and update_live_play (active, visionRadius, resetExplored). Marker layers are ordinary layers and support update_layer/move_layer; hiding a marker layer disables its markers' vision contribution.",
  "Layers and atmosphere order: get_scene layers are topmost-first; layers higher in the stack render on top (V1 layer.index is bottom-up). Use apply_scene_operations with op 'move_layer' or 'update_layer' to reorder/rename/show/hide layers, and op 'add_layer' (type: assets, fog, effects, or markers; optional name/visible/position/relativeLayerId) to create an empty layer. New effects layers are automatically inserted beneath the lowest fog layer so fog occludes smoke/embers/rain by default; for global weather that should show over fog, move the effects layer above the fog layer with move_layer (position:'above' relativeLayerId:fogId or 'top'). In the editor, layers can also be dragged or reordered with Arrow Up/Down. Scene appearance lives in scene.environment (also returned by get_scene): grid color/opacity and ambient light color/intensity; update it with op 'update_scene_environment'. gridColor:null selects automatic contrast inversion; ambient intensity is the unlit baseline brightness used when a fog layer contains lights (default 0.06).",
  "Scene configuration: use apply_scene_operations op 'update_scene_config' to rename a scene (name) or update its table/grid framing: displayGrid (bool), gridOffset ({x,y} in grid units), and gridScale (0.1-10; scales the 5-ft grid on the physical table, changing table.bounds derived from the configured display). get_scene returns the current table offset, scale, rotation, displayGrid, gridUnitFeet, and derived bounds. Scene duplication and deletion are separate campaign-level tools: duplicate_scene copies a scene (and its assets remain shared in the campaign library) under a new sceneKey; delete_scene permanently removes one scene from the cloud campaign while leaving campaign assets in the library. Renaming is also available via update_scene_config so it batches atomically with other scene edits.",
  "Previews and validation: use get_scene_preview in player mode to validate the player view, and mode:'dm' (defaults showGrid/showWalls/showLights/showFogBoundaries true) to inspect color-coded geometry overlays (walls amber, fog magenta, clear cyan, lights yellow, editor-only geometry dashed) without modifying the scene. Add showCoordinates:true to label grid axes/numbers and inspect wall alignment. Named geometry is labeled in DM previews.",
  "Large images and asset reuse: add_scene_asset accepts imageBase64 (3 MB decoded limit due to JSON request limits), imageUrl (public HTTPS, up to 50 MB), or reuseAssetId from list_campaign_assets. For larger generated battlemaps prefer prepare_scene_asset_upload to get a short-lived presigned PUT URL (up to 50 MB), HTTP PUT the raw image bytes to uploadUrl, then call complete_scene_asset_upload with placement fields. Use list_campaign_assets to search/reuse existing campaign images across scenes instead of re-uploading.",
  "Generating images for scene assets: do NOT rely on the phrase 'top-down' alone — image generators often interpret it as a 3/4 or high-angle view. Always include explicit orthographic overhead wording, for example: 'strict 100% orthographic top-down plan view, camera directly overhead pointing straight down along the vertical axis, flat 2D tactical battle map / architectural floor plan, only floors and the tops of objects are visible, walls shown only as thin top-down footprint lines with no vertical wall faces or inner wall surfaces.' Add explicit negative prompts: 'no perspective, no vanishing point, no isometric, no three-quarter or 3/4 view, no high-angle or tilted camera, no diorama, no 3D cutaway, no visible wall elevations or sides of objects, no room depth.' For battle maps, request a full-bleed flat overhead tactical map with even lighting and terrain filling the frame. Battle maps must be designed on a 5 ft x 5 ft square grid scale: make the composition width and height an exact whole number of 5-ft squares (for example 12 x 8 squares), align rooms, corridors, doors, columns, and terrain features to that 5-ft grid (standard doors about one 5-ft square wide, standard corridors about two squares wide), and keep walls and floor seams on 5-ft increments. Do NOT render any grid lines, squares, coordinates, rulers, labels, or text — Fantassist overlays its own grid. For placement in Fantassist, set the asset width and height in grid units so one 5-ft square equals one grid unit (a 12 x 8 square map uses width 12, height 8), preserving the image aspect ratio. For creatures or object tokens, request a single centered subject seen directly from above (only the top of the head and shoulders for creatures), flat 2D sprite on a plain transparent or solid background, no side profile or body; size tokens for the 5-ft grid (a Medium 1x1 creature fills one 5-ft square, a Large 2x2 creature spans two squares per side) and mention that grid occupancy in the prompt so the subject silhouette aligns to square cells. Always specify the target aspect ratio. Resolution and scale: full-scene backgrounds and table-filling battle maps should use a 16:9 aspect ratio and at least 1920x1080 (1080p; larger is fine within upload limits). Individual assets such as tokens, props, or standalone objects should be generated at about 120 pixels per 5 ft grid unit (for example 1x1 square = 120x120 px, 2x2 = 240x240 px, 3x3 = 360x360 px). Before uploading, check that walls, furniture, and creatures show only their tops, parallel lines do not converge, no vertical faces are visible, and the map scale reads as 5 ft per grid square; if not, regenerate using the explicit overhead wording, 5-ft grid scale, resolution/aspect guidance, and negative constraints.",
  "Adding an image: provide exactly one of imageBase64 (raw base64 or a data: URL, 3 MB limit) or imageUrl (a public HTTPS URL, 50 MB limit).",
  "Deep links: tool results include a `url` field linking directly to the relevant Fantassist scene or campaign, plus an MCP resource_link when a specific scene is involved. After creating or editing a scene, image, or transform, always give the user the returned scene `url` as a clickable 'Open in Fantassist' link so they can review and navigate to the change directly. Use the exact URL returned by the tool.",
].join("\n\n");

const handler = createMcpHandler((server) => {
  server.registerTool(
    "list_campaigns",
    {
      title: "List campaigns",
      description: "List the signed-in user's cloud-synced Fantassist campaigns, including scene counts and scene names.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (_args, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      try {
        const campaigns = await listUserCloudCampaigns(createVercelBlobStore(), userId);
        const origin = requestOrigin(ctx);
        return jsonResult({
          campaigns: campaigns.map((campaign) => ({
            id: campaign.id,
            name: campaign.name,
            sceneCount: campaign.sceneCount,
            scenes: campaign.scenes.map((scene) => ({
              key: scene.key,
              name: scene.name,
              version: scene.version,
              ...(origin ? { url: sceneDeepLink(origin, scene.key) } : {}),
            })),
            ...(origin ? { url: campaignDeepLink(origin, campaign.id) } : {}),
            updatedAt: campaign.updatedAt,
          })),
        });
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "get_scene",
    {
      title: "Get scene",
      description: "Get a cloud-synced scene's current state: version, table settings and default table bounds (all coordinates in normal scene grid units, 1 unit = 5 ft, never preview pixels), scene environment (grid color/opacity and ambient light color/intensity), livePlay state (active, vision radius, explored-mask summary), every layer, asset-layer images (with computed pixelsPerGrid scale metadata), fog/clear polygons, walls (with obstructionKind and open state), lights, effects, and marker layers with player indicators (id/name/position/color/visionEnabled), all with their stable ids/names, indexes, transforms, visibility, vertices, and parameters. Layers, assets, and effects are listed visually top-to-bottom (topmost first, matching the editor sidebar); within one asset layer later-created assets render on top and appear earlier, while effects within an effects layer are also returned topmost-first. Use this before editing to discover layer ids, asset ids, geometry ids, and indexes. For spider-webs effects, vertices[0] is the web anchor.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns or create_scene, in campaignId/sceneId format."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ sceneKey }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      try {
        const scene = await getCloudSceneState(createVercelBlobStore(), userId, sceneKey);
        const links = sceneLinks(ctx, scene);
        return jsonResult({ scene: links.scene, ...links.fields }, links.resourceLinks);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "create_scene",
    {
      title: "Create scene",
      description: "Create a new blank scene in a cloud-synced campaign and return its sceneKey. The scene starts with a default table and an empty Assets layer plus a Fog layer. Afterward use apply_scene_operations for all scene content edits. Requires the campaigns:write scope.",
      inputSchema: z.object({
        campaignId: z.string().describe("Campaign id from list_campaigns."),
        name: z.string().describe("Display name for the new scene."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ campaignId, name }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      const scopeError = requireWriteScope(ctx);
      if (scopeError) return scopeError;
      try {
        const scene = await createCloudScene({
          store: createVercelBlobStore(),
          userId,
          campaignId,
          name,
        });
        const links = sceneLinks(ctx, scene);
        return jsonResult({ scene: links.scene, ...links.fields }, links.resourceLinks);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "duplicate_scene",
    {
      title: "Duplicate scene",
      description: "Duplicate an existing cloud-synced scene into a new scene in the same campaign and return the new sceneKey. Media assets stay shared in the campaign asset library. Optional name overrides the default '<Scene> Copy' name. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Source scene key from list_campaigns, get_scene, or create_scene."),
        name: z.string().optional().describe("Optional name for the duplicated scene (1-120 characters). Defaults to a unique '<Name> Copy'."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ sceneKey, name }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      const scopeError = requireWriteScope(ctx);
      if (scopeError) return scopeError;
      try {
        const scene = await duplicateCloudScene({
          store: createVercelBlobStore(),
          userId,
          sceneKey,
          name,
        });
        const links = sceneLinks(ctx, scene);
        return jsonResult({ scene: links.scene, ...links.fields }, links.resourceLinks);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "delete_scene",
    {
      title: "Delete scene",
      description: "Permanently delete a scene from its cloud-synced campaign. Removes the scene blob and manifest entry; campaign assets remain in the campaign asset library. Local browsers signed in with cloud sync will reconcile the deletion. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ sceneKey }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      const scopeError = requireWriteScope(ctx);
      if (scopeError) return scopeError;
      try {
        const result = await deleteCloudScene({
          store: createVercelBlobStore(),
          userId,
          sceneKey,
        });
        const campaignUrl = requestOrigin(ctx);
        const links = campaignUrl ? { campaignUrl: campaignDeepLink(campaignUrl, result.campaignId) } : {};
        return jsonResult({ ...result, ...links });
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "add_scene_asset",
    {
      title: "Add scene image asset",
      description: [
        "Upload an image into a scene's asset layer and place it on the table, just like uploading an image in the Fantassist editor.",
        "Provide exactly one of imageBase64 (raw base64 or a data: URL, max 3 MB) or imageUrl (public HTTPS URL, max 20 MB). Before generating the image, use strict overhead wording instead of just 'top-down': request 'strict 100% orthographic top-down plan view, camera directly overhead pointing straight down, flat 2D battle map / floor plan, only floors and tops of objects visible, walls only as thin top-down footprint lines with no vertical wall faces' plus negative prompts 'no perspective, no vanishing point, no isometric, no three-quarter/3/4 view, no high-angle or tilted camera, no diorama, no 3D cutaway, no visible wall sides or vertical faces.' For battle maps, request a full-bleed flat overhead map designed to a 5 ft x 5 ft square grid scale: whole-square map dimensions (for example 12 x 8 squares), doors/corridors/rooms/terrain aligned to 5-ft increments, and no rendered grid lines, squares, text, borders, or labels — Fantassist draws its own grid. When placing a battle map, set width/height in Fantassist grid units so one 5-ft square equals one grid unit (12 x 8 squares -> width 12, height 8). For tokens, request a single centered subject seen directly from above on a transparent or solid background, sized for 5-ft grid occupancy (Medium 1x1, Large 2x2). Resolution guidance: full-scene table-filling backgrounds/maps should use a 16:9 aspect ratio at 1920x1080 or higher (1080p minimum); individual assets such as tokens, props, or standalone objects should be generated at about 120 pixels per 5-ft grid unit (1x1 = 120x120 px, 2x2 = 240x240 px, 3x3 = 360x360 px). Verify walls, furniture, and creatures show only their tops and the 5-ft scale looks consistent before uploading; regenerate if any sides or perspective angles are visible.",
        "Positions are in table grid units: x/y are the top-left corner of the unrotated image (x right, y down), width/height are the image size in grid units, and rotation is clockwise degrees around the image center. If x/y are omitted the image is centered on the visible table. If width and height are omitted the image is scaled to about half the table height and at most 60% of its width while preserving the image aspect ratio. Only one of width/height is enough — the other follows the image aspect ratio. If layerId is omitted, the scene's first asset layer is used. Requires the campaigns:write scope.",
      ].join(" "),
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        name: z.string().optional().describe("Optional display name for the asset, for example 'Goblin Ambush Map' or 'Red Dragon Token'."),
        imageBase64: z.string().optional().describe("Image bytes as raw base64 or a data:image/... URL (3 MB decoded limit due to JSON request limits). Provide exactly one of imageBase64, imageUrl, or reuseAssetId."),
        imageUrl: z.string().optional().describe("Public HTTPS URL of the image (50 MB limit). Provide exactly one of imageBase64, imageUrl, or reuseAssetId."),
        reuseAssetId: z.string().optional().describe("Existing campaign image asset id from list_campaign_assets to place in this scene without re-uploading. Provide exactly one of reuseAssetId, imageBase64, or imageUrl."),
        mediaType: z.string().optional().describe("Optional image MIME type (for example image/png). Detected from the image when omitted."),
        layerId: z.string().optional().describe("Optional asset layer id from get_scene. Defaults to the first asset layer."),
        x: z.number().optional().describe("Left edge of the unrotated image in table grid units. Omit to center horizontally."),
        y: z.number().optional().describe("Top edge of the unrotated image in table grid units. Omit to center vertically."),
        width: z.number().optional().describe("Image width in table grid units. Must be positive."),
        height: z.number().optional().describe("Image height in table grid units. Must be positive."),
        rotation: z.number().optional().describe("Clockwise rotation in degrees around the image center. Defaults to 0."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      const scopeError = requireWriteScope(ctx);
      if (scopeError) return scopeError;
      try {
        const sourceCount = Number(Boolean(args.imageBase64)) + Number(Boolean(args.imageUrl)) + Number(Boolean(args.reuseAssetId));
        if (sourceCount !== 1) throw new Error("Provide exactly one of imageBase64, imageUrl, or reuseAssetId");
        const result = args.reuseAssetId
          ? await addCloudSceneAssetFromLibrary({
              store: createVercelBlobStore(),
              userId,
              sceneKey: args.sceneKey,
              reuseAssetId: args.reuseAssetId,
              name: args.name,
              layerId: args.layerId,
              x: args.x,
              y: args.y,
              width: args.width,
              height: args.height,
              rotation: args.rotation,
            })
          : await addCloudSceneAsset({
              store: createVercelBlobStore(),
              userId,
              sceneKey: args.sceneKey,
              image: await resolveToolImage({
                imageBase64: args.imageBase64,
                imageUrl: args.imageUrl,
                mediaType: args.mediaType,
              }),
              name: args.name,
              layerId: args.layerId,
              x: args.x,
              y: args.y,
              width: args.width,
              height: args.height,
              rotation: args.rotation,
            });
        const placed = result.scene.assets.find((asset) => asset.id === result.assetId);
        const links = sceneLinks(ctx, result.scene);
        return jsonResult({
          assetId: result.assetId,
          layerId: result.layerId,
          ...("reused" in result ? { reused: result.reused } : {}),
          asset: placed ? {
            id: placed.id,
            name: placed.name,
            layerId: placed.layerId,
            layerName: placed.layerName,
            intrinsicSize: placed.intrinsicSize,
            transform: placed.transform,
            visible: placed.visible,
          } : null,
          scene: links.scene,
          ...links.fields,
        }, links.resourceLinks);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );





  server.registerTool(
    "apply_scene_operations",
    {
      title: "Apply batch scene operations atomically",
      description: [
        "PRIMARY AND ONLY scene-mutation tool. Always use apply_scene_operations for every scene change — even a single wall, fog polygon, light, effect, asset transform/visibility/removal, or layer rename/move — instead of expecting separate per-entity tools. Batch related changes together; individual scene-mutation tools are intentionally not exposed.",
        "Supported operation values: add_fog_polygon, update_fog_polygon, remove_fog_polygon, add_wall, update_wall, remove_wall, add_light, update_light, remove_light, add_effect, update_effect, remove_effect, update_scene_asset, remove_scene_asset, update_layer, move_layer, update_scene_environment, add_marker, update_marker, remove_marker, update_live_play, update_scene_config, add_layer. Each operation uses the same fields and coordinate conventions documented in the parameter descriptions.",
        "All operations run sequentially against one working scene and are committed together in a single manifest/scene update; if any operation fails, no operations are persisted. Operations use named ids when provided, otherwise generated ids, and indexes refer to the state after earlier operations in the batch.",
        "Provide expectedVersion (the scene version from get_scene) for optimistic concurrency; the call rejects with the current version if the scene changed. Set dryRun:true to validate all operations and return provisional per-operation results without writing anything. Set includeScene:true to include the full final scene state (otherwise use get_scene). Set idempotencyKey (1-200 chars) to safely replay the same batch and receive the stored result with replayed:true.",
        "Creating, duplicating, and deleting scenes, uploading asset media (add_scene_asset / prepare_scene_asset_upload / complete_scene_asset_upload), listing assets, and reading/previewing are the only separate tools. All geometry still uses normal scene grid coordinates (1 unit = 5 ft, not preview pixels). Requires the campaigns:write scope.",
      ].join(" "),
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        expectedVersion: z.number().int().optional().describe("Expected current scene version from get_scene for optimistic concurrency control."),
        dryRun: z.boolean().optional().describe("Validate and return provisional results without persisting. Defaults to false."),
        includeScene: z.boolean().optional().describe("Include full final scene state in the response. Defaults to false."),
        idempotencyKey: z.string().optional().describe("Optional 1-200 character idempotency key. Replaying the same key returns the stored result."),
        operations: z.array(sceneBatchOperationSchema).min(1).max(500).describe("Ordered operations to apply atomically."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await applyCloudSceneOperations({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          operations: args.operations,
          expectedVersion: args.expectedVersion,
          dryRun: args.dryRun,
          includeScene: args.includeScene,
          idempotencyKey: args.idempotencyKey,
        });
        const { scene: sceneValue, ...rest } = result;
        const sceneState = sceneValue as { readonly campaignId: string; readonly sceneKey: string; readonly sceneName: string } | undefined;
        const linkTarget = sceneState ?? {
          campaignId: args.sceneKey.slice(0, Math.max(0, args.sceneKey.indexOf("/"))),
          sceneKey: args.sceneKey,
          sceneName: args.sceneKey,
        };
        const links = sceneLinks(ctx, linkTarget);
        return jsonResult({
          ...rest,
          ...(sceneState ? { scene: links.scene } : {}),
          ...links.fields,
        }, links.resourceLinks);
      } catch (error) {
        if (error instanceof SceneOperationError) {
          setToolOutcome(ctx, classifyToolError(error));
          return {
            isError: true,
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                ok: false,
                dryRun: args.dryRun ?? false,
                sceneKey: args.sceneKey,
                failedOperation: { index: error.index, op: error.operation, error: error.message },
                results: error.operationResults,
              }, null, 2),
            }],
          };
        }
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "list_campaign_assets",
    {
      title: "List campaign asset library",
      description: "List/search reusable image and video assets stored in a cloud-synced campaign's asset library. Use an asset id with add_scene_asset.reuseAssetId to place an existing asset in another scene without re-uploading.",
      inputSchema: z.object({
        campaignId: z.string().describe("Campaign id from list_campaigns."),
        query: z.string().optional().describe("Optional case-insensitive name/id search filter."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ campaignId, query }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      try {
        return jsonResult(await listCloudCampaignAssets({
          store: createVercelBlobStore(),
          userId,
          campaignId,
          query,
        }));
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "prepare_scene_asset_upload",
    {
      title: "Prepare direct scene asset upload",
      description: "Create a short-lived presigned Vercel Blob upload URL for large scene images (up to 50 MB), avoiding the 3 MB base64/JSON tool-request limit. Returns uploadUrl, uploadId, method PUT, headers, and expiry. The client must HTTP PUT the raw image bytes to uploadUrl with the returned Content-Type header, then call complete_scene_asset_upload with uploadId and placement fields. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Target scene key from list_campaigns, get_scene, or create_scene."),
        name: z.string().optional().describe("Optional display name for the asset."),
        mediaType: z.string().optional().describe("Optional image MIME type, e.g. image/png or image/jpeg."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await prepareCloudSceneAssetUpload({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          name: args.name,
          mediaType: args.mediaType,
        });
        return jsonResult(result);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "complete_scene_asset_upload",
    {
      title: "Complete direct scene asset upload",
      description: "Finalize an image previously uploaded with prepare_scene_asset_upload and place it in the scene's asset layer using table-grid coordinates (1 unit = 5 ft). Verifies and decodes the uploaded blob, adds it to the scene/manifest, and returns the asset plus scene deep link. Requires the campaigns:write scope.",
      inputSchema: z.object({
        uploadId: z.string().describe("Upload id returned by prepare_scene_asset_upload."),
        sceneKey: z.string().optional().describe("Optional sanity-check scene key; must match the upload session."),
        name: z.string().optional().describe("Optional display name override."),
        layerId: z.string().optional().describe("Optional asset layer id; defaults to the topmost asset layer."),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        rotation: z.number().optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await completeCloudSceneAssetUpload({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );

  server.registerTool(
    "get_scene_preview",
    {
      title: "Get scene preview",
      description: "Render a PNG preview of a cloud-synced scene as viewed on the player table, or in DM/debug mode with color-coded geometry overlays to validate placement without modifying the scene. Use the scene key returned by list_campaigns. Player mode defaults showGrid to the scene's table grid setting; DM mode defaults showGrid/showWalls/showLights/showFogBoundaries to true. Overlay colors: walls amber, conceal-fog magenta, clear-fog cyan, lights yellow, coordinates white; editor-only geometry (visibleOnTable:false) is dashed. Named walls/fog polygons/lights are labeled.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, in campaignId/sceneId format."),
        resolution: z.string().optional().default(DEFAULT_PREVIEW_RESOLUTION).describe("Preview resolution as WIDTHxHEIGHT. Defaults to 1920x1080; use 1280x720 for faster iteration when fine detail is not needed."),
        showGrid: z.boolean().optional().describe("Whether to draw the grid. Defaults to the scene's table grid setting in player mode, or true in DM mode."),
        mode: z.enum(["player", "dm"]).optional().describe("Preview mode: 'player' renders the player-table output; 'dm' enables debug geometry overlays by default. Defaults to 'player'."),
        showWalls: z.boolean().optional().describe("Draw wall polylines (amber). Defaults to true in DM mode, false in player mode."),
        showLights: z.boolean().optional().describe("Draw light bright/dim radius circles (yellow). Defaults to true in DM mode."),
        showFogBoundaries: z.boolean().optional().describe("Draw fog (magenta) and clear-fog (cyan) polygon boundaries. Defaults to true in DM mode."),
        showCoordinates: z.boolean().optional().describe("Draw grid coordinate labels along the table edges and axis numbers. Defaults to false."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ sceneKey, resolution, showGrid, mode, showWalls, showLights, showFogBoundaries, showCoordinates }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return missingAuth(ctx);
      try {
        const preview = await renderCloudScenePreview({
          store: createVercelBlobStore(),
          userId,
          sceneKey,
          resolution,
          showGrid,
          mode,
          showWalls,
          showLights,
          showFogBoundaries,
          showCoordinates,
        });
        const links = sceneLinks(ctx, {
          campaignId: preview.campaignId,
          sceneKey: preview.sceneKey,
          sceneName: preview.sceneName,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                sceneKey: preview.sceneKey,
                sceneName: preview.sceneName,
                campaignId: preview.campaignId,
                campaignName: preview.campaignName,
                resolution: preview.resolution.label,
                showGrid: preview.showGrid,
                mode: preview.mode,
                showWalls: preview.showWalls,
                showLights: preview.showLights,
                showFogBoundaries: preview.showFogBoundaries,
                showCoordinates: preview.showCoordinates,
                ...links.fields,
              }),
            },
            {
              type: "image",
              data: Buffer.from(preview.png).toString("base64"),
              mimeType: "image/png",
            },
            ...links.resourceLinks,
          ],
        };
      } catch (error) {
        return toolError(error, ctx);
      }
    }
  );
}, {
  serverInfo: {
    name: "Fantassist",
    version: "1.0.0",
  },
  instructions: SERVER_INSTRUCTIONS,
  telemetry: {
    route: "fantassist-mcp",
  },
});

const scenePointSchema = z.object({
  x: z.number().describe("Scene grid x coordinate in grid units (1 unit = 5 ft). Not preview pixels."),
  y: z.number().describe("Scene grid y coordinate in grid units (1 unit = 5 ft). Not preview pixels."),
});

const sceneVerticesSchema = z.array(scenePointSchema).describe(
  "Vertices in normal scene grid coordinates (x right, y down; 1 unit = 5 ft). Use the same coordinate space as asset transforms, not preview pixels. A rectangle from (x1,y1) to (x2,y2) is [{x:x1,y:y1},{x:x2,y:y1},{x:x2,y:y2},{x:x1,y:y2}]."
);

const rgbColorSchema = z.object({
  r: z.number().int().min(0).max(255),
  g: z.number().int().min(0).max(255),
  b: z.number().int().min(0).max(255),
});

const rgbaColorSchema = rgbColorSchema.extend({
  a: z.number().int().min(0).max(255).optional().describe("Alpha/energy from 0 to 255. Defaults to 255."),
});

const wallKindSchema = z.enum(["wall", "door", "window", "portcullis"]).describe(
  "Obstruction kind: wall (always blocks light), door or portcullis (blocks light when closed, passes light when open), window (transmits light). Default wall."
);

const effectKindSchema = z.enum(EFFECT_KIND_INPUTS).describe(
  "Effect kind. Canonical: rain, embers, fireflies, cloud, acid-pool, lava-pool, ice-field, creeping-vines, underwater-caustics, heat-shimmer, rgb-shift, arc-lightning, spider-webs, vortex, portal, wall-of-fire. Rain is also the precipitation effect: snow/snowfall/snow-fall/blizzard, sleet, freezing-rain, hail/hailstorm, drizzle, downpour, storm, rainfall, and precipitation are accepted and normalized to rain with weather-specific presets (you can still override density/speed/dropSize/color/opacity). Heat Shimmer distorts the composed map inside its polygon (aliases: heat-haze, heat-distortion, mirage, thermal-haze, hot-air -> heat-shimmer); place its effects layer above the content to distort. RGB Shift glitches red and blue channels of the composed map in discrete horizontal and vertical bands and blocks (aliases: chromatic-aberration, chromatic-shift, rgb-split, color-aberration, prism -> rgb-shift); place its effects layer above the content to shift. Arc Lightning is an open-path barrier effect that runs flashing jagged electric bolts and forks along its polyline path like Wall of Fire (aliases: lightning, electric-arc, thunder, thunderbolt, lightning-storm, chain-lightning -> arc-lightning); it is an additive emissive path effect with a width. Spider Webs anchors a tattered cobweb cluster at the polygon's FIRST vertex, fanning ragged fans, sagging rings, wispy fibers, and torn translucent webbing inward between the edges adjacent to that vertex; place the first vertex on the corner to web, and add another spider-webs effect for another corner (aliases: spider-web, spiderweb, web, cobweb, webbing -> spider-webs). Other aliases: lava/lava_pool/lavaPool/magma -> lava-pool, water-caustics/caustics/waterCaustics -> underwater-caustics, acid -> acid-pool, ice -> ice-field, vines -> creeping-vines, fire-wall/wall_of_fire/wallOfFire -> wall-of-fire, firefly/fire-flies -> fireflies."
);

const effectParamSchemas = {
  density: z.number().optional().describe("Particle emission density per grid² per second. Ranges: rain 0.1-8, embers 0.1-6, fireflies 0.1-6."),
  speed: z.number().optional().describe("Animation speed (RGB Shift: glitch tick rate; Arc Lightning: restrike rate). Ranges: rain 0.5-24, embers 0.25-4, fireflies 0.25-4, cloud 0.02-2.5, acid-pool 0.02-2.5, lava-pool 0.02-2.5, ice-field 0.02-2.5, creeping-vines 0.02-2.5, underwater-caustics 0.02-2.5, heat-shimmer 0.02-2.5, rgb-shift 0.02-2.5, arc-lightning 0.02-2.5, spider-webs 0.02-2.5, vortex 0.02-2.5, portal 0.02-2.5, wall-of-fire 0.5-6."),
  dropSize: z.number().optional().describe("Rain/precipitation particle size in grid units, 0.05-2. Defaults: rain 0.3, snow 0.8, hail 0.55, drizzle 0.16."),
  particleSize: z.number().optional().describe("Embers spark or Fireflies glow size in grid units, 0.03-0.5. Defaults: embers 0.12, fireflies 0.09."),
  coverage: z.number().optional().describe("Cloud or Spider Webs coverage/density fraction 0-1. Defaults: cloud 0.58, spider-webs 0.72."),
  bubbles: z.number().optional().describe("Acid Pool bubble amount 0-1. Default 0.6."),
  crust: z.number().optional().describe("Lava Pool crust coverage fraction 0-1. Default 0.58."),
  minTemperature: z.number().optional().describe("Lava Pool minimum blackbody temperature in kelvin, 400-10000. Default 400."),
  maxTemperature: z.number().optional().describe("Lava Pool maximum blackbody temperature in kelvin, 400-10000, greater than minTemperature. Default 6000."),
  frost: z.number().optional().describe("Ice Field frost coverage fraction 0-1. Default 0.55."),
  growth: z.number().optional().describe("Creeping Vines coverage fraction 0-1. Default 0.65."),
  swirl: z.number().optional().describe("Vortex or Portal spiral coverage and tightness fraction 0-1. Defaults: vortex 0.65, portal 0.7."),
  eyeSize: z.number().optional().describe("Vortex inner eye/opening radius as a fraction of the polygon radius, 0-0.7. Default 0.16."),
  clockwise: z.boolean().optional().describe("Vortex spin direction: true for clockwise, false for counterclockwise. Default true."),
  radius: z.number().optional().describe("Portal radius in grid units, 0.5-20. Default 2.5."),
  rim: z.number().optional().describe("Portal rim thickness and brightness fraction 0-1. Default 0.55."),
  scale: z.number().optional().describe("Feature scale (RGB Shift: scanline band/block scale; Arc Lightning: arc scale) in grid units, 0.25-12. Defaults: cloud 3, acid-pool 2.4, lava-pool 2.6, ice-field 2.8, creeping-vines 2.4, underwater-caustics 3.2, heat-shimmer 2.4, rgb-shift 2.2, arc-lightning 3.2, spider-webs 2.6."),
  turbulence: z.number().optional().describe("Turbulence/chaos fraction 0-1. Defaults: cloud 0.65, acid-pool 0.72, lava-pool 0.65, ice-field 0.58, creeping-vines 0.68, underwater-caustics 0.62, heat-shimmer 0.68, rgb-shift 0.74, arc-lightning 0.68, spider-webs 0.42, vortex 0.64, portal 0.6, wall-of-fire 0.78."),
  width: z.number().optional().describe("Wall of Fire or Arc Lightning path width in grid units, 0.1-6. Defaults: wall-of-fire 1.2, arc-lightning 1.6."),
  intensity: z.number().optional().describe("Wall of Fire flame intensity, Underwater Caustics filament and hot-node intensity relative to ambient glow, Heat Shimmer distortion strength, RGB Shift channel separation, or Arc Lightning bolt intensity, 0-1. Defaults: wall-of-fire 0.86, underwater-caustics 0.72, heat-shimmer 0.62, rgb-shift 0.74, arc-lightning 0.88. Underwater Caustics, Heat Shimmer, RGB Shift, and Arc Lightning opacity fade the complete effect."),
};

const writeLayerIdSchema = z.string().optional();

const layerPositionSchema = z.enum(["top", "bottom", "above", "below"]).describe("Where to move the layer in the visual stack: top, bottom, above relativeLayerId, or below relativeLayerId.");
const layerIdRequiredSchema = z.string().describe("Layer id from get_scene.");
const optionalNameSchema = z.string().optional();
const optionalEntityIdSchema = z.string().optional().describe("Optional stable id (1-128 chars: letters, digits, '.', '_', ':', '-'). Generated when omitted.");
const layerMoveFields = {
  layerId: layerIdRequiredSchema,
  position: layerPositionSchema,
  relativeLayerId: z.string().optional().describe("Required when position is 'above' or 'below'."),
};

const sceneBatchOperationSchema = z.union([
  z.object({
    op: z.literal("add_fog_polygon"),
    collection: z.enum(["fog", "clear"]),
    vertices: sceneVerticesSchema,
    visibleOnTable: z.boolean().optional(),
    layerId: writeLayerIdSchema,
    index: z.number().int().optional(),
    id: optionalEntityIdSchema,
    name: optionalNameSchema,
  }),
  z.object({
    op: z.literal("update_fog_polygon"),
    collection: z.enum(["fog", "clear"]),
    polygonIndex: z.number().int().optional(),
    polygonId: z.string().optional(),
    layerId: writeLayerIdSchema,
    vertices: sceneVerticesSchema.optional(),
    visibleOnTable: z.boolean().optional(),
    name: optionalNameSchema,
  }),
  z.object({
    op: z.literal("remove_fog_polygon"),
    collection: z.enum(["fog", "clear"]),
    polygonIndex: z.number().int().optional(),
    polygonId: z.string().optional(),
    layerId: writeLayerIdSchema,
  }),
  z.object({
    op: z.literal("add_wall"),
    vertices: sceneVerticesSchema,
    visibleOnTable: z.boolean().optional(),
    kind: wallKindSchema.optional(),
    open: z.boolean().optional().describe("For doors and portcullises: true passes light, false blocks. Defaults to false (closed)."),
    layerId: writeLayerIdSchema,
    index: z.number().int().optional(),
    id: optionalEntityIdSchema,
    name: optionalNameSchema,
  }),
  z.object({
    op: z.literal("update_wall"),
    wallIndex: z.number().int().optional(),
    wallId: z.string().optional(),
    layerId: writeLayerIdSchema,
    vertices: sceneVerticesSchema.optional(),
    visibleOnTable: z.boolean().optional(),
    name: optionalNameSchema,
    kind: wallKindSchema.optional(),
    open: z.boolean().optional().describe("For doors and portcullises: true passes light, false blocks."),
  }),
  z.object({
    op: z.literal("remove_wall"),
    wallIndex: z.number().int().optional(),
    wallId: z.string().optional(),
    layerId: writeLayerIdSchema,
  }),
  z.object({
    op: z.literal("add_light"),
    position: scenePointSchema,
    brightLightDistance: z.number().optional(),
    dimLightDistance: z.number().optional(),
    color: rgbaColorSchema.optional(),
    layerId: writeLayerIdSchema,
    index: z.number().int().optional(),
    id: optionalEntityIdSchema,
    name: optionalNameSchema,
  }),
  z.object({
    op: z.literal("update_light"),
    lightIndex: z.number().int().optional(),
    lightId: z.string().optional(),
    layerId: writeLayerIdSchema,
    position: scenePointSchema.optional(),
    brightLightDistance: z.number().optional(),
    dimLightDistance: z.number().optional(),
    color: rgbaColorSchema.optional(),
    name: optionalNameSchema,
  }),
  z.object({
    op: z.literal("remove_light"),
    lightIndex: z.number().int().optional(),
    lightId: z.string().optional(),
    layerId: writeLayerIdSchema,
  }),
  z.object({
    op: z.literal("add_effect"),
    kind: effectKindSchema,
    vertices: sceneVerticesSchema.optional(),
    position: scenePointSchema.optional(),
    name: optionalNameSchema,
    visible: z.boolean().optional(),
    color: rgbColorSchema.optional(),
    opacity: z.number().optional(),
    seed: z.number().int().min(0).max(4294967295).optional(),
    ...effectParamSchemas,
    layerId: writeLayerIdSchema,
    index: z.number().int().optional(),
  }),
  z.object({
    op: z.literal("update_effect"),
    effectId: z.string(),
    layerId: writeLayerIdSchema,
    name: optionalNameSchema,
    visible: z.boolean().optional(),
    vertices: sceneVerticesSchema.optional(),
    position: scenePointSchema.optional(),
    color: rgbColorSchema.optional(),
    opacity: z.number().optional(),
    seed: z.number().int().min(0).max(4294967295).optional(),
    ...effectParamSchemas,
  }),
  z.object({
    op: z.literal("remove_effect"),
    effectId: z.string(),
    layerId: writeLayerIdSchema,
  }),
  z.object({
    op: z.literal("update_scene_asset"),
    assetId: z.string(),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    rotation: z.number().optional(),
    visible: z.boolean().optional(),
  }),
  z.object({ op: z.literal("remove_scene_asset"), assetId: z.string() }),
  z.object({
    op: z.literal("update_layer"),
    layerId: layerIdRequiredSchema,
    name: z.string().optional(),
    visible: z.boolean().optional(),
  }),
  z.object({ op: z.literal("move_layer"), ...layerMoveFields }),
  z.object({
    op: z.literal("update_scene_environment"),
    gridColor: rgbColorSchema.nullable().optional().describe("Grid line RGB color 0-255, or null for automatic contrast inversion (default)."),
    gridOpacity: z.number().min(0).max(1).optional().describe("Grid line opacity 0-1. Default 0.3 on the player table (the editor previews it at 40% strength)."),
    ambientColor: rgbColorSchema.optional().describe("Ambient light RGB color 0-255 used to tint unlit baseline light. Default white."),
    ambientIntensity: z.number().min(0).max(1).optional().describe("Unlit baseline brightness 0-1 when a fog layer contains lights. Default 0.06; 0 is pitch black outside lights."),
  }),
  z.object({
    op: z.literal("update_scene_config"),
    name: z.string().optional().describe("New scene display name (1-120 characters)."),
    displayGrid: z.boolean().optional().describe("Whether the table grid is visible on the player table."),
    gridOffset: scenePointSchema.optional().describe("Table grid origin in scene grid units; shifts the visible table bounds."),
    gridScale: z.number().min(0.1).max(10).optional().describe("Grid scale (0.1-10, default 1). Larger values make each 5-ft grid unit larger on the physical table and reduce derived table.bounds."),
  }),
  z.object({
    op: z.literal("add_layer"),
    type: z.enum(["assets", "fog", "effects", "markers"]).describe("Layer type to create: assets, fog, effects, or markers."),
    name: z.string().optional().describe("Optional layer name (1-120 characters). Defaults to the next numbered name for the type."),
    visible: z.boolean().optional().describe("Layer visibility. Defaults to true."),
    position: z.enum(["top", "bottom", "above", "below"]).optional().describe("Where to insert the layer in the visual stack. Defaults to top."),
    relativeLayerId: z.string().optional().describe("Required when position is 'above' or 'below'."),
  }),
  z.object({
    op: z.literal("add_marker"),
    position: scenePointSchema,
    name: optionalNameSchema,
    color: rgbColorSchema.optional().describe("Marker indicator RGB color 0-255. Defaults to the next unique palette color."),
    visionEnabled: z.boolean().optional().describe("Whether this marker contributes party vision while livePlay.active is true. Defaults to true."),
    layerId: writeLayerIdSchema,
    index: z.number().int().optional(),
    id: optionalEntityIdSchema,
  }),
  z.object({
    op: z.literal("update_marker"),
    markerId: z.string().optional(),
    markerIndex: z.number().int().optional(),
    layerId: writeLayerIdSchema,
    name: optionalNameSchema,
    position: scenePointSchema.optional(),
    color: rgbColorSchema.optional(),
    visionEnabled: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("remove_marker"),
    markerId: z.string().optional(),
    markerIndex: z.number().int().optional(),
    layerId: writeLayerIdSchema,
  }),
  z.object({
    op: z.literal("update_live_play"),
    active: z.boolean().optional().describe("Enable or disable party vision shading on the player table."),
    visionRadius: z.number().gt(0).max(100).optional().describe("Line-of-sight radius in scene grid units (1 unit = 5 ft; default 12 = 60 ft)."),
    resetExplored: z.boolean().optional().describe("When true, clear persisted explored coverage; currently visible cells are re-revealed if vision is active."),
  }),
]);

function overlayWriteAuth(ctx: { readonly http?: { readonly authInfo?: AuthInfo } }): { readonly userId: string } | ReturnType<typeof toolError> {
  const userId = readUserId(ctx);
  if (!userId) return missingAuth(ctx);
  const scopeError = requireWriteScope(ctx);
  if (scopeError) return scopeError;
  return { userId };
}

function sceneActionResult<T extends { readonly scene: { readonly campaignId: string; readonly sceneKey: string; readonly sceneName: string } }>(
  ctx: { readonly http?: { readonly req?: Request } },
  result: T
) {
  const links = sceneLinks(ctx, result.scene);
  return jsonResult({ ...result, scene: links.scene, ...links.fields }, links.resourceLinks);
}

function readUserId(ctx: { readonly http?: { readonly authInfo?: AuthInfo } }): string | null {
  const userId = ctx.http?.authInfo?.extra?.userId;
  return typeof userId === "string" && userId ? userId : null;
}

function requireWriteScope(ctx: { readonly http?: { readonly authInfo?: AuthInfo } }) {
  const scopes = ctx.http?.authInfo?.scopes ?? [];
  if (scopes.includes(MCP_WRITE_SCOPE)) return null;
  return toolError(
    `This tool requires the ${MCP_WRITE_SCOPE} scope. Reconnect this client to Fantassist and approve scene editing access.`,
    ctx,
    { outcome: "request_error", errorType: "forbidden" }
  );
}

function requestOrigin(ctx: { readonly http?: { readonly req?: Request } }): string | null {
  const req = ctx.http?.req;
  if (!req) return null;
  try {
    return getPublicOrigin(req);
  } catch {
    return null;
  }
}

interface SceneLinkTarget {
  readonly campaignId: string;
  readonly sceneKey: string;
  readonly sceneName?: string;
}

function sceneLinks<T extends SceneLinkTarget>(
  ctx: { readonly http?: { readonly req?: Request } },
  scene: T
) {
  const origin = requestOrigin(ctx);
  const url = origin ? sceneDeepLink(origin, scene.sceneKey) : null;
  const campaignUrl = origin ? campaignDeepLink(origin, scene.campaignId) : null;
  const fields = {
    ...(url ? { url } : {}),
    ...(campaignUrl ? { campaignUrl } : {}),
  };
  const resourceLinks = url ? [{
    type: "resource_link" as const,
    uri: url,
    name: scene.sceneName ?? scene.sceneKey,
    title: `Open ${scene.sceneName ?? "scene"} in Fantassist`,
    description: "Open this scene directly in the Fantassist editor.",
  }] : [];
  return {
    scene: { ...scene, ...fields },
    fields,
    resourceLinks,
  };
}

type ToolLinkContent = {
  readonly type: "resource_link";
  readonly uri: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
};

function jsonResult(value: unknown, extraContent: readonly ToolLinkContent[] = []) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
      ...extraContent,
    ],
  };
}

type ToolOutcome = Parameters<typeof experimental_setToolOutcome>[1];

function setToolOutcome(ctx: unknown, outcome: ToolOutcome): void {
  if (!ctx || typeof ctx !== "object" || !("mcpReq" in ctx)) return;
  try {
    experimental_setToolOutcome(ctx as Parameters<typeof experimental_setToolOutcome>[0], outcome);
  } catch {
    // Observability must never break a tool call.
  }
}

function missingAuth(ctx: unknown) {
  return toolError("Cloud sync authentication is required.", ctx, {
    outcome: "request_error",
    errorType: "unauthenticated",
  });
}

function classifyToolError(error: unknown): ToolOutcome {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (error instanceof SceneOperationError) {
    if (/version conflict/i.test(message)) return { outcome: "request_error", errorType: "version_conflict" };
    if (/Unknown|not found|not stored|no longer exists/i.test(message)) return { outcome: "request_error", errorType: "not_found" };
    return { outcome: "request_error", errorType: "invalid_operation" };
  }
  if (error instanceof CloudManifestConflictError) return { outcome: "tool_error", errorType: "manifest_conflict" };
  if (error instanceof CloudNotConfiguredError) return { outcome: "execution_failure", errorType: "cloud_not_configured" };
  if (/Image URL returned HTTP|Image URL redirected|imageUrl host could not be resolved|fetch failed/i.test(message)) {
    return { outcome: "api_error", errorType: "image_fetch_failed" };
  }
  if (/Base64 images|Image is too large|not a readable image|Unsupported image format|invalid dimensions|mediaType must be an image/i.test(message)) {
    return { outcome: "request_error", errorType: "invalid_image" };
  }
  if (/version conflict/i.test(message)) return { outcome: "request_error", errorType: "version_conflict" };
  if (/Unknown|not stored|not found|no longer exists/i.test(message)) return { outcome: "request_error", errorType: "not_found" };
  if (/must|required|Provide|Invalid|invalid|Unsupported|unsupported|already exists|too large|timed out|timeout/i.test(message)) {
    return { outcome: "request_error", errorType: "invalid_request" };
  }
  return { outcome: "execution_failure", errorType: "internal_error" };
}

function toolError(error: unknown, ctx?: unknown, outcome?: ToolOutcome) {
  const classified = outcome ?? classifyToolError(error);
  setToolOutcome(ctx, classified);
  const message = typeof error === "string"
    ? error
    : describeToolError(error);
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: message || "The Fantassist request failed.",
    }],
  };
}

function describeToolError(error: unknown): string {
  const messages: string[] = [];
  collectToolError(error, messages, new Set(), 0);
  return messages.join(" <- ");
}

function collectToolError(value: unknown, messages: string[], seen: Set<unknown>, depth: number): void {
  if (!value || seen.has(value) || depth > 6) return;
  if (typeof value === "object") seen.add(value);
  if (value instanceof Error) {
    if (value.message) messages.push(value.message);
    collectToolError(value.cause, messages, seen, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectToolError(nested, messages, seen, depth + 1);
    }
    return;
  }
  messages.push(String(value));
}

async function verifyToken(request: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;
  try {
    const origin = getPublicOrigin(request);
    const token = await verifyMcpAccessToken(createVercelBlobStore(), bearerToken, origin);
    if (!token) return undefined;
    return {
      token: bearerToken,
      clientId: token.clientId,
      scopes: token.scope.split(/\s+/),
      extra: { userId: token.userId },
    };
  } catch {
    return undefined;
  }
}

const authHandler = withMcpAuth(handler, verifyToken, {
  required: true,
  requiredScopes: [MCP_READ_SCOPE],
  resourceMetadataPath: "/.well-known/oauth-protected-resource",
});

function validateOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    if (new URL(origin).origin === new URL(getPublicOrigin(request)).origin) return null;
  } catch {
    // Fall through to rejection.
  }
  return Response.json({ error: "forbidden_origin" }, { status: 403 });
}

export async function POST(request: Request) {
  return validateOrigin(request) ?? authHandler(request);
}

export async function GET(request: Request) {
  return validateOrigin(request) ?? authHandler(request);
}

export async function DELETE(request: Request) {
  return validateOrigin(request) ?? authHandler(request);
}
