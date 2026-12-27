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
  createCloudScene,
  getCloudSceneState,
  removeCloudSceneAsset,
  resolveToolImage,
  setCloudSceneAssetVisibility,
  updateCloudSceneAssetTransform,
} from "@/cloud/server/scene-editing";
import {
  addCloudSceneEffect,
  addCloudSceneFogPolygon,
  addCloudSceneLight,
  addCloudSceneWall,
  removeCloudSceneEffect,
  removeCloudSceneFogPolygon,
  removeCloudSceneLight,
  removeCloudSceneWall,
  updateCloudSceneEffect,
  updateCloudSceneFogPolygon,
  updateCloudSceneLight,
  updateCloudSceneWall,
} from "@/cloud/server/scene-overlays";
import { renderCloudScenePreview } from "@/cloud/server/scene-preview";

export const runtime = "nodejs";
export const maxDuration = 60;

const SERVER_INSTRUCTIONS = [
  "Fantassist is a virtual tabletop. Campaigns contain scenes rendered onto a physical player table. All scene geometry uses normal scene grid coordinates — NOT preview pixel coordinates: x increases right, y increases down, and 1 grid unit = one 5 ft × 5 ft square at table scale 1. Asset transforms and fog/wall/light/effect vertices all share this same scene coordinate space. Use `get_scene` to read `table.bounds` (the default visible table area in grid units), existing asset transforms, and existing overlay indexes before placing geometry; align fog, walls, lights, and effects to the placed map's coordinates.",
  "Asset transforms: x and y are the top-left corner of the image's unrotated bounding box in grid units; width and height are in grid units; rotation is clockwise degrees around the image center. Keep the width:height ratio equal to the image's pixel aspect ratio to avoid stretching. Asset layers and the assets list in get_scene are ordered visually top-to-bottom (topmost first, matching the editor sidebar): within one asset layer, later-created assets render on top and therefore appear earlier in the list. Use set_scene_asset_visibility to hide or show an asset without deleting it (hidden assets remain in the layer but are skipped on the player table and preview); use remove_scene_asset to permanently remove an asset from the scene and delete its cloud file. Do not use remove_scene_asset when the user only wants to hide something.",
  "Typical workflow: list_campaigns -> get_scene -> optionally generate an image -> add_scene_asset or create_scene -> update_scene_asset to fine-tune placement -> add_fog_polygon/add_wall/add_light/add_effect to build lighting and atmosphere -> get_scene_preview to inspect the result. Use sceneKey values exactly as returned by list_campaigns, get_scene, or create_scene. Geometry tools return updated indexes, and get_scene_preview reflects the changes (use showGrid:false to see atmosphere clearly).",
  "Scene geometry conventions: a rectangle from (x1,y1) to (x2,y2) uses vertices [{x:x1,y:y1},{x:x2,y:y1},{x:x2,y:y2},{x:x1,y:y2}]. `fog` polygons conceal/hide the map on the player table; `clear` polygons punch revealed holes through fog. Walls are open polylines that block light (at least 2 vertices; repeat the first point at the end to close a wall loop). Lights have a position in grid units and bright/dim radii in grid units (brightLightDistance <= dimLightDistance; one grid unit = 5 ft, so 20 ft = 4 units), with RGBA 0-255 color. Rain, embers, and cloud effects use polygon areas; wall-of-fire uses an open polyline path. Colors are integer RGB/RGBA channels 0-255. `visibleOnTable:false` keeps a fog/clear polygon or wall editor-only instead of showing it on the player table; default is true.",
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
      description: "Get a cloud-synced scene's current state: version, table settings and default table bounds (all coordinates in normal scene grid units, 1 unit = 5 ft, never preview pixels), every layer, asset-layer images, fog/clear polygons, walls, lights, and effects with their ids/indexes, transforms, visibility, vertices, and parameters. Layers and the assets array are listed visually top-to-bottom (topmost first, matching the editor sidebar); within one asset layer later-created assets render on top and appear earlier. Use this before editing to discover layer ids, asset ids, and overlay indexes.",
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
        imageBase64: z.string().optional().describe("Image bytes as raw base64 or a data:image/... URL. Cannot be combined with imageUrl."),
        imageUrl: z.string().optional().describe("Public HTTPS URL of the image. Cannot be combined with imageBase64."),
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
        const image = await resolveToolImage({
          imageBase64: args.imageBase64,
          imageUrl: args.imageUrl,
          mediaType: args.mediaType,
        });
        const result = await addCloudSceneAsset({
          store: createVercelBlobStore(),
          userId,
          sceneKey: args.sceneKey,
          image,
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
      description: "Move, resize, or rotate an image asset in a scene's asset layer. Only the fields you provide are changed. Positions and sizes are in table grid units: x/y are the top-left corner of the unrotated image (x right, y down), width/height are the image size, and rotation is clockwise degrees around the center. Keep width:height proportional to the image's pixel aspect ratio. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        assetId: z.string().describe("Asset id from get_scene, add_scene_asset, or update_scene_asset."),
        x: z.number().optional().describe("New left edge in table grid units."),
        y: z.number().optional().describe("New top edge in table grid units."),
        width: z.number().optional().describe("New width in table grid units. Must be positive."),
        height: z.number().optional().describe("New height in table grid units. Must be positive."),
        rotation: z.number().optional().describe("New clockwise rotation in degrees around the image center."),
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
        });
        const links = sceneLinks(ctx, result.scene);
        return jsonResult({
          assetId: result.assetId,
          transform: result.transform,
          scene: links.scene,
          ...links.fields,
        }, links.resourceLinks);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "set_scene_asset_visibility",
    {
      title: "Show or hide scene asset",
      description: "Hide or show an existing image/video asset without deleting it. Hidden assets stay in their layer and remain editable, but are skipped on the player table and preview. Consumes a scene version update so open editors and the cloud sync pick up the change. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, get_scene, or create_scene."),
        assetId: z.string().describe("Asset id from get_scene."),
        visible: z.boolean().describe("True to show the asset on the player table/preview; false to hide it."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, ctx) => {
      const auth = overlayWriteAuth(ctx);
      if ("isError" in auth) return auth;
      try {
        const result = await setCloudSceneAssetVisibility({
          store: createVercelBlobStore(),
          userId: auth.userId,
          sceneKey: args.sceneKey,
          assetId: args.assetId,
          visible: args.visible,
        });
        return sceneActionResult(ctx, result);
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "remove_scene_asset",
    {
      title: "Remove scene asset",
      description: "Permanently remove an image/video asset from its asset layer and delete its cloud media file. This also removes it from the scene state and preview. If the user only wants it hidden from view, use set_scene_asset_visibility instead. Requires the campaigns:write scope.",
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
    "get_scene_preview",
    {
      title: "Get scene preview",
      description: "Render a PNG preview of a cloud-synced scene as it appears on the player table. Use the scene key returned by list_campaigns. The grid visibility defaults to the scene's table grid setting.",
      inputSchema: z.object({
        sceneKey: z.string().describe("Scene key from list_campaigns, in campaignId/sceneId format."),
        resolution: z.string().optional().default(DEFAULT_PREVIEW_RESOLUTION).describe("Preview resolution as WIDTHxHEIGHT. Defaults to 1920x1080."),
        showGrid: z.boolean().optional().describe("Whether to draw the grid in the preview. Defaults to the scene's table grid setting."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ sceneKey, resolution, showGrid }, ctx) => {
      const userId = readUserId(ctx);
      if (!userId) return toolError("Cloud sync authentication is required.");
      try {
        const preview = await renderCloudScenePreview({
          store: createVercelBlobStore(),
          userId,
          sceneKey,
          resolution,
          showGrid,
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
      description: "Update the vertices and/or player-table visibility of an existing fog or clear-fog polygon. Coordinates are normal scene grid units (1 unit = 5 ft), not preview pixels. Only provided fields change. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        collection: z.enum(["fog", "clear"]),
        polygonIndex: z.number().int().describe("Polygon index from get_scene."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        vertices: sceneVerticesSchema.optional(),
        visibleOnTable: z.boolean().optional(),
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
      description: "Remove a fog or clear-fog polygon by index from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        collection: z.enum(["fog", "clear"]),
        polygonIndex: z.number().int(),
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
      description: "Add a light-blocking wall to a scene's fog layer using normal scene grid coordinates (1 unit = 5 ft, same as asset transforms, NOT preview pixels). Walls are open polylines: consecutive vertices form wall segments, and repeating the first point at the end closes a wall loop. Walls block light rays from nearby lights. Creates a Fog layer automatically if none exists. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        vertices: sceneVerticesSchema.describe("Wall polyline vertices in scene grid units. At least two points; repeat the first point at the end to close a loop."),
        visibleOnTable: z.boolean().optional().describe("Whether this wall is visible on the player table. Defaults to true."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        index: z.number().int().optional().describe("Optional insertion index."),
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
      description: "Update an existing wall polyline's vertices and/or visibility. Coordinates are normal scene grid units (1 unit = 5 ft), not preview pixels. Repeat the first vertex at the end to close a loop. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        wallIndex: z.number().int().describe("Wall index from get_scene."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        vertices: sceneVerticesSchema.optional(),
        visibleOnTable: z.boolean().optional(),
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
      description: "Remove a wall by index from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        wallIndex: z.number().int(),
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
      description: "Update an existing light's position, bright/dim radii, and/or color. Coordinates and radii are normal scene grid units (1 unit = 5 ft); brightLightDistance must not exceed dimLightDistance. Only provided fields change. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        lightIndex: z.number().int().describe("Light index from get_scene."),
        layerId: writeLayerIdSchema.describe("Optional fog layer id; defaults to the first fog layer."),
        position: scenePointSchema.optional(),
        brightLightDistance: z.number().optional(),
        dimLightDistance: z.number().optional(),
        color: rgbaColorSchema.optional(),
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
      description: "Remove a light by index from a fog layer. Requires the campaigns:write scope.",
      inputSchema: z.object({
        sceneKey: z.string(),
        lightIndex: z.number().int(),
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
