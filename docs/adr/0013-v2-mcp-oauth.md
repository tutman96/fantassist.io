# ADR 0013: Remote MCP Server With Passkey OAuth

## Status

Accepted.

## Context

Fantassist Cloud stores campaign snapshots in Vercel Blob. AI harnesses such as Claude, ChatGPT, and OpenCode can connect to remote Model Context Protocol (MCP) servers over Streamable HTTP. We want them to authenticate through Fantassist's existing passkey accounts rather than static API keys, and we want future scene-editing tools to build on the same authorization boundary.

The MCP capabilities are intentionally read-only: listing the signed-in user's cloud-synced campaigns and rendering a player-table preview of a scene.

## Decision

### MCP endpoint

`/api/mcp` is handled with `mcp-handler` (`createMcpHandler` + `withMcpAuth`). The handler serves the current stateless MCP specification and falls back to stateless 2025-era Streamable HTTP through the same endpoint. `withMcpAuth` verifies bearer tokens and returns RFC 9728-compliant `401`/`403` challenges pointing at `/.well-known/oauth-protected-resource`, including the required `campaigns:read` scope.

`list_campaigns` returns campaign IDs, names, scene counts, scene names/keys/versions, and update timestamps for cloud-synced campaigns belonging to the token's user.

`get_scene_preview` renders a cloud-synced scene through the shared headless output renderer (the same render plan, vgpu executor, and WGSL shaders as the editor/table/headless CLI) and returns the PNG as MCP image content plus a small JSON metadata text block. It accepts `sceneKey`, an optional `resolution` (`WIDTHxHEIGHT`, default `1920x1080`, max `3840x2160`), and an optional `showGrid` boolean. When `showGrid` is omitted, the scene's table grid setting is used. Cloud scene protobuf bytes, asset-visibility metadata, and referenced image assets are fetched from the user's Blob storage; image assets are decoded to RGBA textures server-side and video/non-image assets fall back to the deterministic placeholder texture. The tool reads `ctx.http.authInfo.extra.userId`, which is populated only from a verified Fantassist OAuth access token.

Requests with an `Origin` header must match the public Fantassist origin; missing `Origin` (typical for server-side MCP clients) is allowed.

### OAuth discovery and clients

Fantassist is both the MCP resource server and the OAuth 2.1 authorization server:

- `/.well-known/oauth-protected-resource` (and the path-suffixed form) returns the protected resource metadata: resource `https://<origin>/api/mcp`, authorization server `<origin>`, and scope `campaigns:read`.
- `/.well-known/oauth-authorization-server` (and `/.well-known/openid-configuration`) returns authorization server metadata, including PKCE `S256`, `authorization_code` + `refresh_token` grants, and `client_id_metadata_document_supported: true`.
- Client registration supports both Client ID Metadata Documents (CIMD, preferred by current MCP clients including OpenCode) and Dynamic Client Registration (`/api/oauth/register`, RFC 7591) for older clients. CIMD documents must be HTTPS URLs with a path, must match their `client_id` exactly, and are limited to public `token_endpoint_auth_method: "none"` clients. Consent displays the CIMD host rather than its self-asserted `client_name`.
- Redirect URIs must be HTTPS or loopback HTTP; loopback ports may vary between registration and authorization requests.

### Passkey authorization and tokens

`/oauth/authorize` is a Fantassist-owned consent page. It reuses the existing passkey WebAuthn flow; if the user has no session, they can create a passkey or sign in before seeing the consent screen. The page lists the requested read-only permission and only approves or denies after explicit user action.

`POST /api/oauth/approve` requires the passkey session cookie, re-validates the authorization request, and issues a one-time authorization code stored in Vercel Blob hashed by code value with a five-minute TTL. The redirect includes `code`, `state`, and RFC 9207 `iss`.

`POST /api/oauth/token` handles authorization-code and refresh-token grants with PKCE verification. Access tokens live for one hour; refresh tokens live for thirty days and rotate on use. Raw tokens are never stored: Vercel Blob stores only SHA-256 hashes under `fantassist/oauth/...`. Registered confidential clients (when DCR requests `client_secret_post` or `client_secret_basic`) have their secret hashed the same way.

Authorization codes and refresh tokens are single-use. Tokens are audience-bound to the MCP resource URL derived from the deployment origin, so tokens from localhost, preview, and production do not cross-accept.

### Configuration and preview deployments

MCP uses the same `BLOB_READ_WRITE_TOKEN`, `FANTASSIST_AUTH_SECRET`, and optional `NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS` configuration as cloud sync. The metadata endpoints derive their origin from request/proxy headers, so preview deployments and production work over HTTPS without hardcoded URLs. Each deployment origin has its own passkey RP ID and must be tested separately.

## Consequences

- AI harnesses discover and authorize against `/api/mcp` without static credentials.
- Passkey accounts remain the only identity; users are not asked for an email or password.
- The MCP audience is the public HTTPS origin; `localhost` tokens do not work on preview/production.
- Campaign listing and scene preview are exposed now. Future scene editing can add tools behind the same OAuth scope/token boundary.
- Preview rendering runs the shared Node headless renderer in the API function. On Linux serverless runtimes it uses a custom Dawn loader with the bundled vgpu Mesa lavapipe software renderer archive under `vendor/lavapipe`, extracted into `/tmp` on first use, plus bundled `libdrm`/`libudev`/`libvulkan` loader libraries exposed through `LD_LIBRARY_PATH`. Cold preview requests can take several seconds while that renderer initializes; the project uses Vercel's Performance function CPU tier to reduce render time. Rendered previews are cached in the campaign's Blob prefix keyed by scene version, asset manifest, resolution, and grid visibility, so repeated requests return the stored PNG immediately and cache entries are cleared as part of the normal stale-blob cleanup when the campaign syncs.
- Token/client/code records live in Blob alongside cloud data and can be garbage-collected by TTL checks on use.
