import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { generateProtectedResourceMetadata, metadataCorsOptionsRequestHandler } from "mcp-handler";

import { MCP_SCOPES, mcpResourceUrl, normalizeOAuthOrigin } from "@/cloud/server/oauth";
import { requestOrigin } from "@/cloud/server/http";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  const origin = normalizeOAuthOrigin(requestOrigin(request));
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [origin],
    resourceUrl: mcpResourceUrl(origin),
    additionalMetadata: {
      resource_name: "Fantassist MCP",
      scopes_supported: [...MCP_SCOPES],
      bearer_methods_supported: ["header"],
    },
  });
  return NextResponse.json(metadata, {
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
    },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
