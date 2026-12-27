import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { z } from "zod";

import { DEFAULT_PREVIEW_RESOLUTION } from "@/cloud/contracts";
import { campaignDeepLink, sceneDeepLink } from "@/cloud/links";
import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { listUserCloudCampaigns } from "@/cloud/server/campaigns";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE, verifyMcpAccessToken } from "@/cloud/server/oauth";
import {
  addCloudSceneAsset,
  addCloudSceneAssetFromLibrary,
  createCloudScene,
  getCloudSceneState,
  listCloudCampaignAssets,
  removeCloudSceneAsset,
  resolveToolImage,
  updateCloudSceneAssetTransform,
} from "@/cloud/server/scene-editing";
import {
  completeCloudSceneAssetUpload,
  prepareCloudSceneAssetUpload,
} from "@/cloud/server/scene-upload";
import {
  addCloudSceneEffect,
  addCloudSceneFogPolygon,
  addCloudSceneLight,
  addCloudSceneWall,
  applyCloudSceneOperations,
  moveCloudSceneLayer,
  removeCloudSceneEffect,
  removeCloudSceneFogPolygon,
  removeCloudSceneLight,
  removeCloudSceneWall,
  SceneOperationError,
  updateCloudSceneEffect,
  updateCloudSceneFogPolygon,
  updateCloudSceneLayer,
  updateCloudSceneLight,
  updateCloudSceneWall,
} from "@/cloud/server/scene-overlays";
import { renderCloudScenePreview } from "@/cloud/server/scene-preview";

export const runtime = "nodejs";
export const maxDuration = 60;

const SERVER_INSTRUCTIONS = [
  "Fantassist is a virtual tabletop. Campaigns contain scenes rendered onto a physical player table. All scene geometry uses normal scene grid coordinates — NOT preview pixel coordinates: x increases right, y increases down, and 1 grid unit = one 5 ft × 5 ft square at table scale 1. Asset transforms and fog/wall/light/effect vertices all share this same scene coordinate space. Use `get_scene` to read `table.bounds` (the default visible table area in grid units), existing asset transforms, and existing overlay indexes before placing geometry; align fog, walls, lights, and effects to the placed map's coordinates.",
  "Asset transforms: x and y are the top-left corner of the image's unrotated bounding box in grid units; width and height are in grid units; rotation is clockwise degrees around the image center. Keep the width:height ratio equal to the image's pixel aspect ratio to avoid stretching. Asset layers and the assets list in get_scene are ordered visually top-to-bottom (topmost first, matching the editor sidebar): within one asset layer, later-created assets render on top and therefore appear earlier in the list. Use update_scene_asset with visible:false or visible:true to hide/show an asset alongside optional transform changes (hidden assets remain in the layer but are skipped on the player table and preview); use remove_scene_asset to permanently remove an asset from the scene and delete its cloud file. Do not use remove_scene_asset when the user only wants to hide something.",
  "Typical workflow: list_campaigns -> get_scene -> optionally generate/upload an image -> add_scene_asset, reuse an existing campaign asset, or create_scene -> update_scene_asset to fine-tune placement/visibility -> build lighting and atmosphere -> get_scene_preview to inspect the result. Use sceneKey values exactly as returned by list_campaigns, get_scene, or create_scene. Geometry tools return updated ids/indexes, and get_scene_preview reflects the changes (use showGrid:false to see atmosphere clearly).",
  "Batch orchestration: when changing more than a couple of walls/fog polygons/lights/effects/assets/layers, prefer apply_scene_operations to apply them atomically in one tool call (up to 500 operations). Pass expectedVersion from get_scene for optimistic concurrency, use dryRun:true to validate first, includeScene:true only when you need full scene state, and use a unique idempotencyKey so retries return the original result with replayed:true instead of applying twice. Operations run sequentially and see earlier operations' changes; if any operation fails nothing is committed and the error includes per-operation results so far.",
  "Scene geometry conventions: a rectangle from (x1,y1) to (x2,y2) uses vertices [{x:x1,y:y1},{x:x2,y:y1},{x:x2,y:y2},{x:x1,y:y2}]. `fog` polygons conceal/hide the map on the player table; `clear` polygons punch revealed holes through fog. Walls are open or closed polylines that block light and can frame rooms, partitions, counters, or other opaque boundaries (at least 2 vertices; repeat the first point at the end to close a loop). Lights have a position in grid units and bright/dim radii in grid units (brightLightDistance <= dimLightDistance; one grid unit = 5 ft, so 20 ft = 4 units), with RGBA 0-255 color. Rain, embers, and cloud effects use polygon areas; wall-of-fire uses an open polyline path. Colors are integer RGB/RGBA channels 0-255. `visibleOnTable:false` keeps a fog/clear polygon or wall editor-only instead of showing it on the player table; default is true.",
  "Named geometry and stable ids: fog polygons, walls, and lights support optional `name` (shown in the editor sidebar/inspector) and stable `id`. Add tools generate an id when omitted and return it; update/remove tools accept the stable id (polygonId/wallId/lightId, or effectId for effects) or legacy index. Prefer stable ids in follow-up calls, especially after batches or reordering. get_scene lists layers and assets topmost-first matching the editor sidebar.",
  "Layers and atmosphere order: get_scene layers are topmost-first; layers higher in the stack render on top (V1 layer.index is bottom-up). Use move_layer and update_layer to reorder/rename/show/hide layers. New effects layers are automatically inserted beneath the lowest fog layer so fog occludes smoke/embers/rain by default; for global weather that should show over fog, move the effects layer above the fog layer with move_layer (position:'above' relativeLayerId:fogId or 'top'). In the editor, layers can also be dragged or reordered with Arrow Up/Down.",
  "Previews and validation: use get_scene_preview in player mode to validate the player view, and mode:'dm' (defaults showGrid/showWalls/showLights/showFogBoundaries true) to inspect color-coded geometry overlays (walls amber, fog magenta, clear cyan, lights yellow, editor-only geometry dashed) without modifying the scene. Add showCoordinates:true to label grid axes/numbers and inspect wall alignment. Named geometry is labeled in DM previews.",
  "Large images and asset reuse: add_scene_asset accepts imageBase64 (3 MB decoded limit due to JSON request limits), imageUrl (public HTTPS, up to 50 MB), or reuseAssetId from list_campaign_assets. For larger generated battlemaps prefer prepare_scene_asset_upload to get a short-lived presigned PUT URL (up to 50 MB), HTTP PUT the raw image bytes to uploadUrl, then call complete_scene_asset_upload with placement fields. Use list_campaign_assets to search/reuse existing campaign images across scenes instead of re-uploading.",
  "Generating images for scene assets: do NOT rely on the phrase 'top-down' alone — image generators often interpret it as a 3/4 or high-angle view. Always include explicit orthographic overhead wording, for example: 'strict 100% orthographic top-down plan view, camera directly overhead pointing straight down along the vertical axis, flat 2D tactical battle map / architectural floor plan, only floors and the tops of objects are visible, walls shown only as thin top-down footprint lines with no vertical wall faces or inner wall surfaces.' Add explicit negative prompts: 'no perspective, no vanishing point, no isometric, no three-quarter or 3/4 view, no high-angle or tilted camera, no diorama, no 3D cutaway, no visible wall elevations or sides of objects, no room depth.' For battle maps, request a full-bleed flat overhead tactical map with even lighting and terrain filling the frame. Battle maps must be designed on a 5 ft x 5 ft square grid scale: make the composition width and height an exact whole number of 5-ft squares (for example 12 x 8 squares), align rooms, corridors, doors, columns, and terrain features to that 5-ft grid (standard doors about one 5-ft square wide, standard corridors about two squares wide), and keep walls and floor seams on 5-ft increments. Do NOT render any grid lines, squares, coordinates, rulers, labels, or text — Fantassist overlays its own grid. For placement in Fantassist, set the asset width and height in grid units so one 5-ft square equals one grid unit (a 12 x 8 square map uses width 12, height 8), preserving the image aspect ratio. For creatures or object tokens, request a single centered subject seen directly from above (only the top of the head and shoulders for creatures), flat 2D sprite on a plain transparent or solid background, no side profile or body; size tokens for the 5-ft grid (a Medium 1x1 creature fills one 5-ft square, a Large 2x2 creature spans two squares per side) and mention that grid occupancy in the prompt so the subject silhouette aligns to square cells. Always specify the target aspect ratio. Resolution and scale: full-scene backgrounds and table-filling battle maps should use a 16:9 aspect ratio and at least 1920x1080 (1080p; larger is fine within upload limits). Individual assets such as tokens, props, or standalone objects should be generated at about 120 pixels per 5 ft grid unit (for example 1x1 square = 120x120 px, 2x2 = 240x240 px, 3x3 = 360x360 px). Before uploading, check that walls, furniture, and creatures show only their tops, parallel lines do not converge, no vertical faces are visible, and the map scale reads as 5 ft per grid square; if not, regenerate using the explicit overhead wording, 5-ft grid scale, resolution/aspect guidance, and negative constraints.",
  "Adding an image: provide exactly one of imageBase64 (raw base64 or a data: URL, 3 MB limit) or imageUrl (a public HTTPS URL, 20 MB limit).",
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
      if (!userId) return toolError("Cloud sync authentication is required.");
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
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "get_scene",
    {
      title: "Get scene",
      description: "Get a cloud-synced scene's current state: version, table settings and default table bounds (all coordinates in normal scene grid units, 1 unit = 5 ft, never preview pixels), every layer, asset-layer images (with computed pixelsPerGrid scale metadata), fog/clear polygons, walls, lights, and effects with their stable ids/names, indexes, transforms, visibility, vertices, and parameters. Layers and the assets array are listed visually top-to-bottom (topmost first, matching the editor sidebar); within one asset layer later-created assets render on top and appear earlier. Use this before editing to discover layer ids, asset ids, geometry ids, and indexes.",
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
      if (!userId) return toolError("Cloud sync authentication is required.");
      try {
        const scene = await getCloudSceneState(createVercelBlobStore(), userId, sceneKey);
        const links = sceneLinks(ctx, scene);
        return jsonResult({ scene: links.scene, ...links.fields }, links.resourceLinks);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "create_scene",
    {
      title: "Create scene",
      description: "Create a new blank scene in a cloud-synced campaign and return its sceneKey. The scene starts with a default table and an empty Assets layer plus a Fog layer. Requires the campaigns:write scope.",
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
      if (!userId) return toolError("Cloud sync authentication is required.");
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
        return toolError(error);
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
      if (!userId) return toolError("Cloud sync authentication is required.");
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
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_scene_asset",
    {
      title: "Update scene image asset",
      description: "Move, resize, rotate, hide, or show an image/video asset in a scene's asset layer. Only the fields you provide are changed, so transform and visibility can be updated together or independently. Positions and sizes are in table grid units: x/y are the top-left corner of the unrotated image (x right, y down), width/height are the image size, and rotation is clockwise degrees around the center. Keep width:height proportional to the image's pixel aspect ratio. Setting visible:false hides the asset from the player table and preview without deleting it; visible:true restores it. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        assetId: z.string().describe("Asset id from get_scene, add_scene_asset, or update_scene_asset."),
        x: z.number().optional().describe("New left edge in table grid units."),
        y: z.number().optional().describe("New top edge in table grid units."),
        width: z.number().optional().describe("New width in table grid units. Must be positive."),
        height: z.number().optional().describe("New height in table grid units. Must be positive."),
        rotation: z.number().optional().describe("New clockwise rotation in degrees around the image center."),
        visible: z.boolean().optional().describe("Set false to hide the asset from the player table/preview without deleting it; true to show it."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return toolError("Cloud sync authentication is required.");
      const scopeError = requireWriteScope(ctx);
      if (scopeError) return scopeError;
      try {
        const result = await updateCloudSceneAssetTransform({
          store: createVercelBlobStore(),
          userId,
          sceneKey: args.sceneKey,
          assetId: args.assetId,
          x: args.x,
          y: args.y,
          width: args.width,
          height: args.height,
          rotation: args.rotation,
          visible: args.visible,
        });
        const links = sceneLinks(ctx, result.scene);
        return jsonResult({
          assetId: result.assetId,
          transform: result.transform,
          visible: result.visible,
          scene: links.scene,
          ...links.fields,
        }, links.resourceLinks);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_scene_asset",
    {
      title: "Remove scene asset",
      description: "Permanently remove an image/video asset from its asset layer and delete its cloud media file. This also removes it from the scene state and preview. If the user only wants it hidden from view, use update_scene_asset with visible:false instead. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        assetId: z.string().describe("Asset id from get_scene."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await removeCloudSceneAsset({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          assetId: args.assetId,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_layer",
    {
      title: "Update layer",
      description: "Rename a scene layer and/or show/hide it. Layer visibility is separate from individual entity visibility. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        layerId: layerIdRequiredSchema,
        name: z.string().optional().describe("New layer name."),
        visible: z.boolean().optional().describe("Whether the layer renders."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await updateCloudSceneLayer({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "move_layer",
    {
      title: "Move layer in stack",
      description: "Reorder a layer in the scene stack. Layers are drawn bottom-to-top, so higher layers render on top; get_scene lists layers topmost-first. Effects layers placed below fog layers are occluded by fog (default puzzling fog-aware atmosphere), while effects layers above fog layers act as global weather. Use position 'below' with relativeLayerId set to a fog layer id to place an effects layer beneath fog, or 'top' to put it above everything. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        ...layerMoveFields,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await moveCloudSceneLayer({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "apply_scene_operations",
    {
      title: "Apply batch scene operations atomically",
      description: [
        "Apply many scene mutations as one atomic batch, avoiding one tool call per wall/fog/light/effect/asset/layer edit.",
        "Supported operations mirror the individual write tools: add/update/remove fog or clear-fog polygons, walls, lights, and effects; update or remove scene assets (transform and/or visible); update layers; move layers.",
        "All operations run sequentially against one working scene and are committed together in a single manifest/scene update; if any operation fails, no operations are persisted. Operations use named ids when provided, otherwise generated ids, and indexes refer to the state after earlier operations in the batch.",
        "Provide expectedVersion (the scene version from get_scene) for optimistic concurrency; the call rejects with the current version if the scene changed. Set dryRun:true to validate all operations and return provisional per-operation results without writing anything. Set includeScene:true to include the full final scene state (otherwise use get_scene). Set idempotencyKey (1-200 chars) to safely replay the same batch and receive the stored result with replayed:true.",
        "Texture/asset uploads are not part of a batch; call add_scene_asset or the upload flow separately. All geometry still uses normal scene grid coordinates (1 unit = 5 ft, not preview pixels). Requires the campaigns:write scope.",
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
        return toolError(error);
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
      if (!userId) return toolError("Cloud sync authentication is required.");
      try {
        return jsonResult(await listCloudCampaignAssets({
          store: createVercelBlobStore(),
          userId,
          campaignId,
          query,
        }));
      } catch (error) {
        return toolError(error);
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
        return toolError(error);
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
        return toolError(error);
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
        resolution: z.string().optional().default(DEFAULT_PREVIEW_RESOLUTION).describe("Preview resolution as WIDTHxHEIGHT. Defaults to 1920x1080."),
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
      if (!userId) return toolError("Cloud sync authentication is required.");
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
        return toolError(error);
      }
    }
  );
  registerOverlayTools(server);
}, {
  serverInfo: {
    name: "Fantassist",
    version: "1.0.0",
  },
  instructions: SERVER_INSTRUCTIONS,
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

const effectParamSchemas = {
  density: z.number().optional().describe("Particle emission density per grid² per second. Ranges: rain 0.1-8, embers 0.1-6."),
  speed: z.number().optional().describe("Animation speed. Ranges: rain 0.5-24, embers 0.25-4, cloud 0.02-2.5, wall-of-fire 0.5-6."),
  dropSize: z.number().optional().describe("Rain drop size in grid units, 0.05-2. Default 0.3."),
  particleSize: z.number().optional().describe("Embers spark size in grid units, 0.03-0.5. Default 0.12."),
  coverage: z.number().optional().describe("Cloud coverage fraction 0-1. Default 0.58."),
  scale: z.number().optional().describe("Cloud turbulence scale in grid units, 0.25-12. Default 3."),
  turbulence: z.number().optional().describe("Turbulence fraction 0-1. Defaults: cloud 0.65, wall-of-fire 0.78."),
  width: z.number().optional().describe("Wall of Fire thickness in grid units, 0.1-6. Default 1.2."),
  intensity: z.number().optional().describe("Wall of Fire intensity 0-1. Default 0.86."),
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

const sceneBatchOperationSchema = z.discriminatedUnion("op", [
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
    kind: z.enum(["rain", "embers", "cloud", "wall-of-fire"]),
    vertices: sceneVerticesSchema,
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
]);

function registerOverlayTools(server: McpServer): void {
  const writeAnnotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } as const;
  const removeAnnotations = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  } as const;

  server.registerTool(
    "add_fog_polygon",
    {
      title: "Add fog or clear-fog polygon",
      description: "Add a polygon to a scene's fog layer using normal scene grid coordinates (same coordinate space as asset transforms, NOT preview pixels; 1 unit = 5 ft). collection 'fog' conceals/hides the map with fog; collection 'clear' punches a revealed hole through fog. Creates a Fog layer automatically if none exists. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        collection: z.enum(["fog", "clear"]).describe("'fog' hides/conceals the area; 'clear' reveals a hole through fog."),
        vertices: sceneVerticesSchema,
        visibleOnTable: z.boolean().optional().describe("Whether this polygon renders on the player table. Defaults to true."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id from get_scene; defaults to the first fog layer."),
        index: z.number().int().optional().describe("Optional insertion index within the collection."),
        id: z.string().optional().describe("Optional stable id (1-128 chars). Generated when omitted."),
        name: z.string().optional().describe("Optional descriptive name shown in the editor and returned by get_scene."),
      }),
      annotations: writeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await addCloudSceneFogPolygon({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          collection: args.collection,
          vertices: args.vertices,
          visibleOnTable: args.visibleOnTable,
          layerId: args.layerId,
          index: args.index,
          id: args.id,
          name: args.name,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_fog_polygon",
    {
      title: "Update fog or clear-fog polygon",
      description: "Update an existing fog or clear-fog polygon by polygonId (preferred stable id) or polygonIndex. Can change vertices, player-table visibility, and/or name. Coordinates are normal scene grid units (1 unit = 5 ft), not preview pixels. Only provided fields change. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        collection: z.enum(["fog", "clear"]),
        polygonIndex: z.number().int().optional().describe("Polygon index from get_scene. Provide polygonId or polygonIndex."),
        polygonId: z.string().optional().describe("Stable polygon id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        vertices: sceneVerticesSchema.optional(),
        visibleOnTable: z.boolean().optional(),
        name: z.string().optional().describe("New descriptive name; empty string clears the name."),
      }),
      annotations: { ...writeAnnotations, idempotentHint: true },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await updateCloudSceneFogPolygon({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_fog_polygon",
    {
      title: "Remove fog or clear-fog polygon",
      description: "Remove a fog or clear-fog polygon by polygonId (preferred) or polygonIndex from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        collection: z.enum(["fog", "clear"]),
        polygonIndex: z.number().int().optional().describe("Polygon index from get_scene. Provide polygonId or polygonIndex."),
        polygonId: z.string().optional().describe("Stable polygon id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
      }),
      annotations: removeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await removeCloudSceneFogPolygon({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "add_wall",
    {
      title: "Add light-blocking wall",
      description: "Add a light-blocking wall/boundary to a scene's fog layer using normal scene grid coordinates (1 unit = 5 ft, same as asset transforms, NOT preview pixels). Walls are open or closed polylines: consecutive vertices form segments, and repeating the first point at the end closes a loop. Besides blocking light rays from nearby lights, walls can represent room boundaries, partitions, counters, pillars, or other opaque barriers. Creates a Fog layer automatically if none exists. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        vertices: sceneVerticesSchema.describe("Wall polyline vertices in scene grid units. At least two points; repeat the first point at the end to close a loop."),
        visibleOnTable: z.boolean().optional().describe("Whether this wall is visible on the player table. Defaults to true."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        index: z.number().int().optional().describe("Optional insertion index."),
        id: z.string().optional().describe("Optional stable id (1-128 chars). Generated when omitted."),
        name: z.string().optional().describe("Optional descriptive name shown in the editor and returned by get_scene."),
      }),
      annotations: writeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await addCloudSceneWall({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          vertices: args.vertices,
          visibleOnTable: args.visibleOnTable,
          layerId: args.layerId,
          index: args.index,
          id: args.id,
          name: args.name,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_wall",
    {
      title: "Update wall",
      description: "Update an existing wall by wallId (preferred stable id) or wallIndex. Can change vertices, player-table visibility, and/or name. Coordinates are normal scene grid units (1 unit = 5 ft), not preview pixels. Repeat the first vertex at the end to close a loop. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        wallIndex: z.number().int().optional().describe("Wall index from get_scene. Provide wallId or wallIndex."),
        wallId: z.string().optional().describe("Stable wall id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        vertices: sceneVerticesSchema.optional(),
        visibleOnTable: z.boolean().optional(),
        name: z.string().optional().describe("New descriptive name; empty string clears the name."),
      }),
      annotations: { ...writeAnnotations, idempotentHint: true },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await updateCloudSceneWall({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_wall",
    {
      title: "Remove wall",
      description: "Remove a wall by wallId (preferred) or wallIndex from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        wallIndex: z.number().int().optional().describe("Wall index from get_scene. Provide wallId or wallIndex."),
        wallId: z.string().optional().describe("Stable wall id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
      }),
      annotations: removeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await removeCloudSceneWall({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "add_light",
    {
      title: "Add light",
      description: "Add a colored light source to a scene's fog layer. Position and light radii use normal scene grid units (1 unit = 5 ft, same as asset transforms, NOT preview pixels). brightLightDistance and dimLightDistance are in grid units and brightLightDistance must not exceed dimLightDistance; defaults are 4 and 8 units (20 ft and 40 ft). Color channels are integers 0-255; defaults to white. Creates a Fog layer automatically if none exists. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        position: scenePointSchema,
        brightLightDistance: z.number().optional().describe("Bright light radius in grid units (1 unit = 5 ft). Default 4 (20 ft). Must be <= dimLightDistance."),
        dimLightDistance: z.number().optional().describe("Dim light radius in grid units (1 unit = 5 ft). Default 8 (40 ft)."),
        color: rgbaColorSchema.optional().describe("Light color/energy RGBA 0-255. Defaults to opaque white {r:255,g:255,b:255,a:255}."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        index: z.number().int().optional().describe("Optional insertion index."),
        id: z.string().optional().describe("Optional stable id (1-128 chars). Generated when omitted."),
        name: z.string().optional().describe("Optional descriptive name shown in the editor and returned by get_scene."),
      }),
      annotations: writeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await addCloudSceneLight({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          light: {
            position: args.position,
            brightLightDistance: args.brightLightDistance,
            dimLightDistance: args.dimLightDistance,
            color: args.color,
          },
          layerId: args.layerId,
          index: args.index,
          id: args.id,
          name: args.name,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_light",
    {
      title: "Update light",
      description: "Update an existing light by lightId (preferred stable id) or lightIndex. Can change position, bright/dim radii, color, and/or name. Coordinates and radii are normal scene grid units (1 unit = 5 ft); brightLightDistance must not exceed dimLightDistance. Only provided fields change. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        lightIndex: z.number().int().optional().describe("Light index from get_scene. Provide lightId or lightIndex."),
        lightId: z.string().optional().describe("Stable light id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        position: scenePointSchema.optional(),
        brightLightDistance: z.number().optional(),
        dimLightDistance: z.number().optional(),
        color: rgbaColorSchema.optional(),
        name: z.string().optional().describe("New descriptive name; empty string clears the name."),
      }),
      annotations: { ...writeAnnotations, idempotentHint: true },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await updateCloudSceneLight({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_light",
    {
      title: "Remove light",
      description: "Remove a light by lightId (preferred) or lightIndex from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        lightIndex: z.number().int().optional().describe("Light index from get_scene. Provide lightId or lightIndex."),
        lightId: z.string().optional().describe("Stable light id from get_scene (preferred over index)."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
      }),
      annotations: removeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await removeCloudSceneLight({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "add_effect",
    {
      title: "Add atmospheric effect",
      description: "Add a procedural atmospheric effect to a scene's effects layer using normal scene grid coordinates (1 unit = 5 ft, same as asset transforms, NOT preview pixels). rain, embers, and cloud use a closed polygon area (at least 3 vertices); wall-of-fire uses an open polyline path (at least 2 vertices). Optional colors are integer RGB 0-255; opacity 0-1; seed is a uint32. Defaults: rain {color:166,211,255; opacity:0.2; density:3.5; speed:9; dropSize:0.3}; embers {color:255,113,42; opacity:0.78; density:1.6; speed:1.2; particleSize:0.12}; cloud {color:96,101,110; opacity:0.64; coverage:0.58; speed:0.18; scale:3; turbulence:0.65}; wall-of-fire {color:255,91,24; opacity:0.9; width:1.2; intensity:0.86; speed:1.3; turbulence:0.78}. Creates an Effects layer automatically if none exists. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        kind: z.enum(["rain", "embers", "cloud", "wall-of-fire"]).describe("Effect kind. rain/embers/cloud use polygon areas; wall-of-fire uses an open path."),
        vertices: sceneVerticesSchema,
        name: z.string().optional().describe("Effect display name. Defaults to the kind label."),
        visible: z.boolean().optional().describe("Whether the effect is active/visible. Defaults to true."),
        color: rgbColorSchema.optional().describe("RGB 0-255. Defaults depend on kind."),
        opacity: z.number().optional().describe("Opacity 0-1."),
        seed: z.number().int().min(0).max(4294967295).optional().describe("Deterministic animation seed (uint32). Random when omitted."),
        ...effectParamSchemas,
        layerId: writeLayerIdSchema.describe("Optional effects layer id; defaults to the first effects layer."),
        index: z.number().int().optional().describe("Optional insertion index."),
      }),
      annotations: writeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      const { sceneKey, layerId, index, ...effect } = args;
      try {
        const result = await addCloudSceneEffect({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey,
          effect,
          layerId,
          index,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "update_effect",
    {
      title: "Update atmospheric effect",
      description: "Update an existing effect by effectId. The effect kind cannot change; remove and recreate to change kinds. Vertices/coordinates are normal scene grid units (1 unit = 5 ft), not preview pixels. Only provided fields change; cloud presets can be applied with smoke {color:96,101,110; opacity:0.64; coverage:0.58; speed:0.18; scale:3; turbulence:0.65}, poison {color:91,166,82; opacity:0.58; coverage:0.55; speed:0.12; scale:2.5; turbulence:0.8}, mist {color:190,207,218; opacity:0.34; coverage:0.72; speed:0.08; scale:5; turbulence:0.35}, or dust {color:171,128,84; opacity:0.5; coverage:0.5; speed:0.3; scale:3.5; turbulence:0.55}. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        effectId: z.string().describe("Effect id from get_scene."),
        layerId: writeLayerIdSchema.describe("Optional effects layer id; searches effects layers when omitted."),
        name: z.string().optional(),
        visible: z.boolean().optional(),
        vertices: sceneVerticesSchema.optional(),
        color: rgbColorSchema.optional(),
        opacity: z.number().optional(),
        seed: z.number().int().min(0).max(4294967295).optional(),
        ...effectParamSchemas,
      }),
      annotations: { ...writeAnnotations, idempotentHint: true },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      const { sceneKey, effectId, layerId, ...update } = args;
      try {
        const result = await updateCloudSceneEffect({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey,
          effectId,
          layerId,
          update,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_effect",
    {
      title: "Remove atmospheric effect",
      description: "Remove an effect by effectId from an effects layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        effectId: z.string(),
        layerId: writeLayerIdSchema.describe("Optional effects layer id; searches effects layers when omitted."),
      }),
      annotations: removeAnnotations,
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await removeCloudSceneEffect({
          store: createVercelBlobStore(),
          userId: auth.userId,
          ...args,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );
}

function overlayWriteAuth(ctx: { readonly http?: { readonly authInfo?: AuthInfo } }): { readonly userId: string } | ReturnType<typeof toolError> {
  const userId = readUserId(ctx);
  if (!userId) return toolError("Cloud sync authentication is required.");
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
  return toolError(`This tool requires the ${MCP_WRITE_SCOPE} scope. Reconnect this client to Fantassist and approve scene editing access.`);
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

function toolError(error: unknown) {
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
