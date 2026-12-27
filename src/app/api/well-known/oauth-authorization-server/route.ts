import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { metadataCorsOptionsRequestHandler } from "mcp-handler";

import { authorizationServerMetadata } from "@/cloud/server/oauth";
import { requestOrigin } from "@/cloud/server/http";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  return NextResponse.json(authorizationServerMetadata(requestOrigin(request)), {
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
    },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
