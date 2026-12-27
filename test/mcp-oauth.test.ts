import assert from "node:assert/strict";
import test from "node:test";

import { parseCloudPreviewResolution } from "../src/cloud/contracts";
import { campaignDeepLink, sceneDeepLink } from "../src/cloud/links";
import {
  authenticateOAuthClient,
  authorizationRedirectUrl,
  authorizationServerMetadata,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  hashOAuthValue,
  MCP_READ_SCOPE,
  MCP_SCOPE,
  MCP_WRITE_SCOPE,
  mcpResourceUrl,
  OAuthError,
  protectedResourceMetadata,
  refreshOAuthTokens,
  registerOAuthClient,
  resolveOAuthClient,
  validateAuthorizationRequest,
  verifyMcpAccessToken,
  type OAuthAuthorizeRequest,
} from "../src/cloud/server/oauth";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const ORIGIN = "http://localhost:3000";
const REDIRECT_URI = "http://localhost:43123/callback";

function pkce() {
  const verifier = "a".repeat(64);
  return { verifier, challenge: hashOAuthValue(verifier) };
}

async function registerPublicClient(store: MemoryCloudBlobStore, redirectUri = REDIRECT_URI) {
  return registerOAuthClient(store, {
    client_name: "OpenCode",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
}

async function authorizeRequest(store: MemoryCloudBlobStore, clientId: string, redirectUri = REDIRECT_URI) {
  const { challenge } = pkce();
  return validateAuthorizationRequest(store, {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: MCP_SCOPE,
    resource: mcpResourceUrl(ORIGIN),
    state: "state-123",
  }, ORIGIN);
}

test("MCP deep links target the canonical campaign and scene editor routes", () => {
  assert.equal(
    campaignDeepLink("https://app.fantassist.io/", "campaign-1"),
    "https://app.fantassist.io/campaigns/campaign-1"
  );
  assert.equal(
    sceneDeepLink("https://app.fantassist.io", "campaign-1/scene-a"),
    "https://app.fantassist.io/campaigns/campaign-1/scenes/scene-a"
  );
  assert.equal(
    sceneDeepLink("http://localhost:3000", "campaign 1/scene/a"),
    "http://localhost:3000/campaigns/campaign%201/scenes/scene%2Fa"
  );
  assert.equal(sceneDeepLink("https://app.fantassist.io", "invalid"), null);
  assert.equal(sceneDeepLink("https://app.fantassist.io", "campaign-1/"), null);
});

test("scene preview resolution defaults to 1080p and validates requested sizes", () => {
  assert.deepEqual(parseCloudPreviewResolution(undefined), { width: 1920, height: 1080, label: "1920x1080" });
  assert.deepEqual(parseCloudPreviewResolution(" 1280x720 "), { width: 1280, height: 720, label: "1280x720" });
  assert.throws(() => parseCloudPreviewResolution("wide"), /WIDTHxHEIGHT/);
  assert.throws(() => parseCloudPreviewResolution("32x32"), /between 64 and 3840/);
  assert.throws(() => parseCloudPreviewResolution("4096x2160"), /between 64 and 3840/);
  assert.throws(() => parseCloudPreviewResolution("3840x2161"), /too large/);
});

test("MCP metadata advertises the protected resource and authorization server", () => {
  const resource = protectedResourceMetadata(ORIGIN);
  assert.equal(resource.resource, `${ORIGIN}/api/mcp`);
  assert.deepEqual(resource.authorization_servers, [ORIGIN]);
  assert.deepEqual(resource.scopes_supported, [MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
  const server = authorizationServerMetadata(ORIGIN);
  assert.equal(server.issuer, ORIGIN);
  assert.equal(server.authorization_endpoint, `${ORIGIN}/oauth/authorize`);
  assert.equal(server.token_endpoint, `${ORIGIN}/api/oauth/token`);
  assert.equal(server.registration_endpoint, `${ORIGIN}/api/oauth/register`);
  assert.equal(server.client_id_metadata_document_supported, true);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
});

test("authorization requests grant read and/or write scopes with write implying read", async () => {
  const store = new MemoryCloudBlobStore();
  const registered = await registerPublicClient(store);
  const request = (scope?: string) => validateAuthorizationRequest(store, {
    response_type: "code",
    client_id: registered.client_id,
    redirect_uri: REDIRECT_URI,
    code_challenge: hashOAuthValue("a".repeat(64)),
    code_challenge_method: "S256",
    ...(scope === undefined ? {} : { scope }),
    resource: mcpResourceUrl(ORIGIN),
  }, ORIGIN);

  assert.equal((await request(undefined)).scope, `${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`);
  assert.equal((await request(MCP_READ_SCOPE)).scope, MCP_READ_SCOPE);
  assert.equal((await request(MCP_WRITE_SCOPE)).scope, `${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`);
  assert.equal((await request(`${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`)).scope, `${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`);
  await assert.rejects(
    () => request("campaigns:admin"),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_scope"
  );
});

test("dynamic client registration supports public PKCE clients and enforces redirect rules", async () => {
  const store = new MemoryCloudBlobStore();
  const registered = await registerPublicClient(store);
  assert.match(registered.client_id, /^mcp_/);
  assert.equal(registered.token_endpoint_auth_method, "none");
  assert.equal("client_secret" in registered, false);
  const client = await resolveOAuthClient(store, registered.client_id);
  assert.equal(client.clientName, "OpenCode");
  assert.deepEqual(client.redirectUris, [REDIRECT_URI]);

  await assert.rejects(
    () => registerOAuthClient(store, {
      client_name: "Bad redirect",
      redirect_uris: ["http://example.com/callback"],
      token_endpoint_auth_method: "none",
    }),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_redirect_uri"
  );

  const request = await authorizeRequest(store, registered.client_id);
  assert.equal(request.clientName, "OpenCode");
  assert.equal(request.scope, MCP_SCOPE);
  assert.equal(request.resource, `${ORIGIN}/api/mcp`);

  const differentPort = await authorizeRequest(store, registered.client_id, "http://localhost:55555/callback");
  assert.equal(differentPort.redirectUri, "http://localhost:55555/callback");

  await assert.rejects(
    () => authorizeRequest(store, registered.client_id, "http://localhost:43123/other"),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_request"
  );
  await assert.rejects(
    () => validateAuthorizationRequest(store, {
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: REDIRECT_URI,
      code_challenge: hashOAuthValue("a".repeat(64)),
      code_challenge_method: "S256",
      resource: "https://evil.example/api/mcp",
    }, ORIGIN),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_target"
  );
  await assert.rejects(
    () => validateAuthorizationRequest(store, {
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: REDIRECT_URI,
      code_challenge: hashOAuthValue("a".repeat(64)),
      code_challenge_method: "plain",
    }, ORIGIN),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_request"
  );
});

test("authorization codes exchange for access and refresh tokens with PKCE and rotation", async () => {
  const store = new MemoryCloudBlobStore();
  const registered = await registerPublicClient(store);
  const client = await resolveOAuthClient(store, registered.client_id);
  const request: OAuthAuthorizeRequest = await authorizeRequest(store, registered.client_id);
  const code = await createAuthorizationCode(store, request, "user-1");

  const redirect = authorizationRedirectUrl(request, ORIGIN, { code });
  const redirectUrl = new URL(redirect);
  assert.equal(redirectUrl.searchParams.get("code"), code);
  assert.equal(redirectUrl.searchParams.get("state"), "state-123");
  assert.equal(redirectUrl.searchParams.get("iss"), ORIGIN);

  const { verifier } = pkce();
  const wrongVerifier = "b".repeat(64);
  await assert.rejects(
    () => exchangeAuthorizationCode(store, {
      client,
      code,
      redirectUri: REDIRECT_URI,
      codeVerifier: wrongVerifier,
    }, ORIGIN),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_grant"
  );

  // Codes are one-time use even when verification fails.
  await assert.rejects(
    () => exchangeAuthorizationCode(store, {
      client,
      code,
      redirectUri: REDIRECT_URI,
      codeVerifier: verifier,
    }, ORIGIN),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_grant"
  );

  const freshCode = await createAuthorizationCode(store, request, "user-1");
  const tokens = await exchangeAuthorizationCode(store, {
    client,
    code: freshCode,
    redirectUri: REDIRECT_URI,
    codeVerifier: verifier,
    resource: mcpResourceUrl(ORIGIN),
  }, ORIGIN);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, MCP_SCOPE);
  assert.ok(tokens.access_token.length > 30);
  assert.ok(tokens.refresh_token.length > 30);

  const verified = await verifyMcpAccessToken(store, tokens.access_token, ORIGIN);
  assert.equal(verified?.userId, "user-1");
  assert.equal(verified?.clientId, registered.client_id);
  assert.equal(await verifyMcpAccessToken(store, tokens.access_token, "https://other.example"), null);
  assert.equal(await verifyMcpAccessToken(store, "invalid-token", ORIGIN), null);

  const refreshed = await refreshOAuthTokens(store, {
    client,
    refreshToken: tokens.refresh_token,
  }, ORIGIN);
  assert.notEqual(refreshed.access_token, tokens.access_token);
  assert.notEqual(refreshed.refresh_token, tokens.refresh_token);
  await assert.rejects(
    () => refreshOAuthTokens(store, { client, refreshToken: tokens.refresh_token }, ORIGIN),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_grant"
  );
  assert.equal((await verifyMcpAccessToken(store, refreshed.access_token, ORIGIN))?.userId, "user-1");
});

test("confidential registered clients require their client secret", async () => {
  const store = new MemoryCloudBlobStore();
  const registered = await registerOAuthClient(store, {
    client_name: "Confidential client",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "client_secret_post",
  });
  assert.equal(typeof registered.client_secret, "string");
  const client = await authenticateOAuthClient(store, {
    authorizationHeader: null,
    clientId: registered.client_id,
    clientSecret: registered.client_secret,
  });
  assert.equal(client.clientId, registered.client_id);
  await assert.rejects(
    () => authenticateOAuthClient(store, {
      authorizationHeader: null,
      clientId: registered.client_id,
      clientSecret: "wrong-secret",
    }),
    (error: unknown) => error instanceof OAuthError && error.error === "invalid_client"
  );
  const basic = Buffer.from(`${registered.client_id}:${registered.client_secret}`).toString("base64");
  const viaBasic = await authenticateOAuthClient(store, {
    authorizationHeader: `Basic ${basic}`,
  });
  assert.equal(viaBasic.clientId, registered.client_id);
});

test("ChatGPT CIMD metadata resolves as a public client when private_key_jwt is also offered", async () => {
  const store = new MemoryCloudBlobStore();
  const clientId = "https://chatgpt.com/oauth/client.json";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), clientId);
    return new Response(JSON.stringify({
      client_id: clientId,
      client_uri: "https://chatgpt.com/",
      redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      client_name: "ChatGPT",
      token_endpoint_auth_signing_alg: "RS256",
      jwks_uri: "https://chatgpt.com/oauth/jwks.json",
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const client = await resolveOAuthClient(store, clientId);
    assert.equal(client.clientName, "chatgpt.com");
    assert.equal(client.tokenEndpointAuthMethod, "none");
    const request = await validateAuthorizationRequest(store, {
      response_type: "code",
      client_id: clientId,
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      code_challenge: hashOAuthValue("c".repeat(64)),
      code_challenge_method: "S256",
    }, ORIGIN);
    assert.equal(request.clientId, clientId);
    const serverMetadata = authorizationServerMetadata(ORIGIN);
    assert.ok(serverMetadata.token_endpoint_auth_methods_supported.includes("none"));
    assert.equal(serverMetadata.token_endpoint_auth_methods_supported.includes("private_key_jwt"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Client ID Metadata Documents resolve clients by URL and are validated", async () => {
  const store = new MemoryCloudBlobStore();
  const clientId = "https://client.example/oauth/metadata.json";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), clientId);
    return new Response(JSON.stringify({
      client_id: clientId,
      client_name: "Example MCP Client",
      redirect_uris: ["https://client.example/oauth/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const client = await resolveOAuthClient(store, clientId);
    assert.equal(client.clientId, clientId);
    assert.equal(client.clientName, "client.example");
    assert.equal(client.source, "cimd");
    const request = await validateAuthorizationRequest(store, {
      response_type: "code",
      client_id: clientId,
      redirect_uri: "https://client.example/oauth/callback",
      code_challenge: hashOAuthValue("b".repeat(64)),
      code_challenge_method: "S256",
    }, ORIGIN);
    assert.equal(request.clientName, "client.example");
    await assert.rejects(
      () => validateAuthorizationRequest(store, {
        response_type: "code",
        client_id: clientId,
        redirect_uri: "https://attacker.example/callback",
        code_challenge: hashOAuthValue("b".repeat(64)),
        code_challenge_method: "S256",
      }, ORIGIN),
      (error: unknown) => error instanceof OAuthError && error.error === "invalid_request"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
