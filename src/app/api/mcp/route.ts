import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, getPublicOrigin, withMcpAuth } from "mcp-handler";
import { z } from "zod";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { listUserCloudCampaigns } from "@/cloud/server/campaigns";
import { MCP_SCOPE, verifyMcpAccessToken } from "@/cloud/server/oauth";

export const runtime = "nodejs";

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
      const userId = ctx.http?.authInfo?.extra?.userId;
      if (typeof userId !== "string" || !userId) {
        return {
          isError: true,
          content: [{ type: "text", text: "Cloud sync authentication is required." }],
        };
      }
      const campaigns = await listUserCloudCampaigns(createVercelBlobStore(), userId);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            campaigns: campaigns.map((campaign) => ({
              id: campaign.id,
              name: campaign.name,
              sceneCount: campaign.sceneCount,
              scenes: campaign.scenes.map((scene) => ({
                key: scene.key,
                name: scene.name,
                version: scene.version,
              })),
              updatedAt: campaign.updatedAt,
            })),
          }, null, 2),
        }],
      };
    }
  );
}, {
  serverInfo: {
    name: "Fantassist",
    version: "1.0.0",
  },
});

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
  requiredScopes: [MCP_SCOPE],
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
