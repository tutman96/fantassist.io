import type { AuthInfo } from "@modelcontextprotocol/server";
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
  resolveToolImage,
  updateCloudSceneAssetTransform,
} from "@/cloud/server/scene-editing";
import { renderCloudScenePreview } from "@/cloud/server/scene-preview";

export const runtime = "nodejs";
export const maxDuration = 60;

const SERVER_INSTRUCTIONS = [
  "Fantassist is a virtual tabletop. Campaigns contain scenes rendered onto a physical player table. Scene positions and sizes are measured in table grid units (normally 1 unit = 1 grid square).",
  "Asset transforms: x and y are the top-left corner of the image's unrotated bounding box in grid units (x increases right, y increases down); width and height are in grid units; rotation is clockwise degrees around the image center. Keep the width:height ratio equal to the image's pixel aspect ratio to avoid stretching.",
  "Typical workflow: list_campaigns -> get_scene -> optionally generate an image -> add_scene_asset or create_scene -> update_scene_asset to fine-tune placement -> get_scene_preview to inspect the result. Use sceneKey values exactly as returned by list_campaigns, get_scene, or create_scene.",
  "Generating images for scene assets: do NOT rely on the phrase 'top-down' alone — image generators often interpret it as a 3/4 or high-angle view. Always include explicit orthographic overhead wording, for example: 'strict 100% orthographic top-down plan view, camera directly overhead pointing straight down along the vertical axis, flat 2D tactical battle map / architectural floor plan, only floors and the tops of objects are visible, walls shown only as thin top-down footprint lines with no vertical wall faces or inner wall surfaces.' Add explicit negative prompts: 'no perspective, no vanishing point, no isometric, no three-quarter or 3/4 view, no high-angle or tilted camera, no diorama, no 3D cutaway, no visible wall elevations or sides of objects, no room depth.' For battle maps, request a full-bleed flat overhead tactical map with even lighting and terrain filling the frame. Battle maps must be designed on a 5 ft x 5 ft square grid scale: make the composition width and height an exact whole number of 5-ft squares (for example 12 x 8 squares), align rooms, corridors, doors, columns, and terrain features to that 5-ft grid (standard doors about one 5-ft square wide, standard corridors about two squares wide), and keep walls and floor seams on 5-ft increments. Do NOT render any grid lines, squares, coordinates, rulers, labels, or text — Fantassist overlays its own grid. For placement in Fantassist, set the asset width and height in grid units so one 5-ft square equals one grid unit (a 12 x 8 square map uses width 12, height 8), preserving the image aspect ratio. For creatures or object tokens, request a single centered subject seen directly from above (only the top of the head and shoulders for creatures), flat 2D sprite on a plain transparent or solid background, no side profile or body; size tokens for the 5-ft grid (a Medium 1x1 creature fills one 5-ft square, a Large 2x2 creature spans two squares per side) and mention that grid occupancy in the prompt so the subject silhouette aligns to square cells. Always specify the target aspect ratio (for example 16:9 for a table-filling battle map or 1:1 for a token). Before uploading, check that walls, furniture, and creatures show only their tops, parallel lines do not converge, no vertical faces are visible, and the map scale reads as 5 ft per grid square; if not, regenerate using the explicit overhead wording, 5-ft grid scale, and negative constraints.",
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
      description: "Get a cloud-synced scene's current state: version, table settings, layers, and asset layers' images with their asset ids, names, intrinsic pixel sizes, transforms (x, y, width, height, rotation), and visibility. Use this before editing a scene to discover layer ids and asset ids.",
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
        "Provide exactly one of imageBase64 (raw base64 or a data: URL, max 3 MB) or imageUrl (public HTTPS URL, max 20 MB). Before generating the image, use strict overhead wording instead of just 'top-down': request 'strict 100% orthographic top-down plan view, camera directly overhead pointing straight down, flat 2D battle map / floor plan, only floors and tops of objects visible, walls only as thin top-down footprint lines with no vertical wall faces' plus negative prompts 'no perspective, no vanishing point, no isometric, no three-quarter/3/4 view, no high-angle or tilted camera, no diorama, no 3D cutaway, no visible wall sides or vertical faces.' For battle maps, request a full-bleed flat overhead map designed to a 5 ft x 5 ft square grid scale: whole-square map dimensions (for example 12 x 8 squares), doors/corridors/rooms/terrain aligned to 5-ft increments, and no rendered grid lines, squares, text, borders, or labels — Fantassist draws its own grid. When placing a battle map, set width/height in Fantassist grid units so one 5-ft square equals one grid unit (12 x 8 squares -> width 12, height 8). For tokens, request a single centered subject seen directly from above on a transparent or solid background, sized for 5-ft grid occupancy (Medium 1x1, Large 2x2). Verify walls, furniture, and creatures show only their tops and the 5-ft scale looks consistent before uploading; regenerate if any sides or perspective angles are visible.",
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
}, {
  serverInfo: {
    name: "Fantassist",
    version: "1.0.0",
  },
  instructions: SERVER_INSTRUCTIONS,
});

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
