import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  oauthAccessTokenPath,
  oauthClientPath,
  oauthCodePath,
  oauthRefreshTokenPath,
  requireSafeId,
} from "../contracts";
import type { CloudBlobStore } from "./blob-store";

export const MCP_READ_SCOPE = "campaigns:read";
export const MCP_WRITE_SCOPE = "campaigns:write";
export const MCP_SCOPES = [MCP_READ_SCOPE, MCP_WRITE_SCOPE] as const;
export const MCP_SCOPE = MCP_READ_SCOPE;
export const MCP_SCOPE_DESCRIPTION = "Read, preview, and edit cloud-synced Fantassist campaigns";
export const OAUTH_CODE_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const CLIENT_METADATA_CACHE_MS = 5 * 60 * 1000;

export type TokenEndpointAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClientRecord {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  readonly secretHash?: string;
  readonly source: "dcr" | "cimd";
  readonly createdAt: string;
}

export interface OAuthAuthorizeRequest {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
  readonly scope: string;
  readonly resource: string;
  readonly state?: string;
}

interface AuthorizationCodeRecord {
  readonly userId: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
  readonly scope: string;
  readonly resource: string;
  readonly createdAt: string;
  readonly expiresAt: number;
}

interface OAuthTokenRecord {
  readonly userId: string;
  readonly clientId: string;
  readonly scope: string;
  readonly resource: string;
  readonly createdAt: string;
  readonly expiresAt: number;
}

export interface OAuthTokenResponse {
  readonly access_token: string;
  readonly token_type: "Bearer";
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly scope: string;
}

export interface VerifiedAccessToken {
  readonly userId: string;
  readonly clientId: string;
  readonly scope: string;
  readonly resource: string;
}

export class OAuthError extends Error {
  constructor(
    readonly error: string,
    description: string,
    readonly status = 400
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

const clientMetadataCache = new Map<string, { readonly expiresAt: number; readonly client: OAuthClientRecord }>();

export function normalizeOAuthOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

export function mcpResourceUrl(origin: string): string {
  return `${normalizeOAuthOrigin(origin)}/api/mcp`;
}

export function oauthIssuer(origin: string): string {
  return normalizeOAuthOrigin(origin);
}

export function protectedResourceMetadata(origin: string) {
  const base = normalizeOAuthOrigin(origin);
  return {
    resource: mcpResourceUrl(base),
    resource_name: "Fantassist MCP",
    authorization_servers: [base],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata(origin: string) {
  const base = normalizeOAuthOrigin(origin);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [...MCP_SCOPES],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function hashOAuthValue(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

export function randomOAuthValue(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export async function registerOAuthClient(store: CloudBlobStore, input: unknown) {
  if (!isRecord(input)) throw new OAuthError("invalid_client_metadata", "Client registration body must be JSON");
  const redirectUris = parseRedirectUris(input.redirect_uris);
  const clientName = typeof input.client_name === "string" && input.client_name.trim()
    ? input.client_name.trim().slice(0, 120)
    : "MCP client";
  const authMethod = parseTokenEndpointAuthMethod(input.token_endpoint_auth_method);
  const grantTypes = parseStringArray(input.grant_types);
  if (grantTypes && !grantTypes.includes("authorization_code")) {
    throw new OAuthError("invalid_client_metadata", "Client must support the authorization_code grant");
  }
  const responseTypes = parseStringArray(input.response_types);
  if (responseTypes && !responseTypes.includes("code")) {
    throw new OAuthError("invalid_client_metadata", "Client must support the code response type");
  }

  const clientId = `mcp_${randomOAuthValue(18)}`;
  const clientSecret = authMethod === "none" ? undefined : `mcp_secret_${randomOAuthValue(32)}`;
  const record: OAuthClientRecord = {
    clientId,
    clientName,
    redirectUris,
    tokenEndpointAuthMethod: authMethod,
    ...(clientSecret ? { secretHash: hashOAuthValue(clientSecret) } : {}),
    source: "dcr",
    createdAt: new Date().toISOString(),
  };
  await store.putJson(oauthClientPath(clientId), record);
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
  };
}

export async function resolveOAuthClient(store: CloudBlobStore, clientId: string): Promise<OAuthClientRecord> {
  if (clientId.length > 2048) throw new OAuthError("invalid_client", "Client id is too long");
  if (isClientMetadataUrl(clientId)) return resolveClientMetadataDocument(clientId);
  if (!isSafeOpaqueClientId(clientId)) throw new OAuthError("invalid_client", "Unknown OAuth client");
  const raw = await store.getJson<unknown>(oauthClientPath(clientId));
  if (!raw) throw new OAuthError("invalid_client", "Unknown OAuth client", 401);
  return parseStoredClientRecord(raw);
}

export async function validateAuthorizationRequest(
  store: CloudBlobStore,
  raw: Readonly<Record<string, string | undefined>>,
  origin: string
): Promise<OAuthAuthorizeRequest> {
  const clientId = raw.client_id?.trim();
  if (!clientId) throw new OAuthError("invalid_request", "client_id is required");
  const client = await resolveOAuthClient(store, clientId);

  if (raw.response_type !== "code") {
    throw new OAuthError("unsupported_response_type", "response_type must be code");
  }
  const redirectUri = raw.redirect_uri?.trim();
  if (!redirectUri) throw new OAuthError("invalid_request", "redirect_uri is required");
  if (!client.redirectUris.some((registered) => redirectUriMatches(registered, redirectUri))) {
    throw new OAuthError("invalid_request", "redirect_uri is not registered for this client");
  }
  if (raw.code_challenge_method !== "S256") {
    throw new OAuthError("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  const codeChallenge = raw.code_challenge?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
    throw new OAuthError("invalid_request", "code_challenge is invalid");
  }
  const expectedResource = mcpResourceUrl(origin);
  const resource = raw.resource?.trim();
  if (resource && normalizeResource(resource) !== normalizeResource(expectedResource)) {
    throw new OAuthError("invalid_target", "resource does not match the Fantassist MCP endpoint");
  }
  if (raw.state !== undefined && raw.state.length > 2048) {
    throw new OAuthError("invalid_request", "state is too long");
  }
  const requestedScope = raw.scope?.trim();
  if (requestedScope && requestedScope.length > 500) {
    throw new OAuthError("invalid_scope", "Requested scope is too long");
  }
  const supportedScopes = new Set<string>(MCP_SCOPES);
  const requestedScopes = requestedScope ? requestedScope.split(/\s+/).filter(Boolean) : [];
  const selectedScopes = new Set(requestedScopes.length === 0
    ? MCP_SCOPES
    : requestedScopes.filter((scope) => supportedScopes.has(scope)));
  if (selectedScopes.size === 0) {
    throw new OAuthError("invalid_scope", `Requested scope is not supported; supported scopes are ${MCP_SCOPES.join(" ")}`);
  }
  if (selectedScopes.has(MCP_WRITE_SCOPE)) selectedScopes.add(MCP_READ_SCOPE);
  const grantedScopes = MCP_SCOPES.filter((scope) => selectedScopes.has(scope));
  return {
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri,
    codeChallenge,
    codeChallengeMethod: "S256",
    scope: grantedScopes.join(" "),
    resource: expectedResource,
    ...(raw.state ? { state: raw.state } : {}),
  };
}

export async function createAuthorizationCode(
  store: CloudBlobStore,
  request: OAuthAuthorizeRequest,
  userId: string
): Promise<string> {
  const code = randomOAuthValue(32);
  const now = Date.now();
  const record: AuthorizationCodeRecord = {
    userId,
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    codeChallengeMethod: "S256",
    scope: request.scope,
    resource: request.resource,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + OAUTH_CODE_TTL_MS,
  };
  await store.putJson(oauthCodePath(hashOAuthValue(code)), record);
  return code;
}

export function authorizationRedirectUrl(
  request: Pick<OAuthAuthorizeRequest, "redirectUri" | "state">,
  origin: string,
  response: { readonly code: string } | { readonly error: string; readonly errorDescription: string }
): string {
  const url = new URL(request.redirectUri);
  if ("code" in response) {
    url.searchParams.set("code", response.code);
  } else {
    url.searchParams.set("error", response.error);
    url.searchParams.set("error_description", response.errorDescription);
  }
  if (request.state) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", oauthIssuer(origin));
  return url.toString();
}

export async function exchangeAuthorizationCode(
  store: CloudBlobStore,
  input: {
    readonly client: OAuthClientRecord;
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier: string;
    readonly resource?: string;
  },
  origin: string
): Promise<OAuthTokenResponse> {
  if (!input.code || !input.redirectUri || !input.codeVerifier) {
    throw new OAuthError("invalid_request", "code, redirect_uri, and code_verifier are required");
  }
  const codePath = oauthCodePath(hashOAuthValue(input.code));
  const record = await store.getJson<AuthorizationCodeRecord>(codePath);
  if (!record) throw new OAuthError("invalid_grant", "Authorization code is invalid or already used");
  await store.delete([codePath]);
  if (record.expiresAt <= Date.now()) throw new OAuthError("invalid_grant", "Authorization code has expired");
  if (record.clientId !== input.client.clientId) throw new OAuthError("invalid_grant", "Authorization code was issued to another client");
  if (record.redirectUri !== input.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri does not match the authorization request");
  const expectedResource = mcpResourceUrl(origin);
  if (normalizeResource(record.resource) !== normalizeResource(expectedResource)) {
    throw new OAuthError("invalid_target", "Authorization code is not valid for this MCP endpoint");
  }
  if (input.resource && normalizeResource(input.resource) !== normalizeResource(record.resource)) {
    throw new OAuthError("invalid_target", "resource parameter does not match the authorization request");
  }
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(input.codeVerifier)
    || hashOAuthValue(input.codeVerifier) !== record.codeChallenge) {
    throw new OAuthError("invalid_grant", "PKCE code_verifier does not match code_challenge");
  }
  return issueTokenPair(store, {
    userId: record.userId,
    clientId: record.clientId,
    scope: record.scope,
    resource: record.resource,
  });
}

export async function refreshOAuthTokens(
  store: CloudBlobStore,
  input: {
    readonly client: OAuthClientRecord;
    readonly refreshToken: string;
    readonly resource?: string;
  },
  origin: string
): Promise<OAuthTokenResponse> {
  if (!input.refreshToken) throw new OAuthError("invalid_request", "refresh_token is required");
  const refreshPath = oauthRefreshTokenPath(hashOAuthValue(input.refreshToken));
  const record = await store.getJson<OAuthTokenRecord>(refreshPath);
  if (!record) throw new OAuthError("invalid_grant", "Refresh token is invalid or already used");
  await store.delete([refreshPath]);
  if (record.expiresAt <= Date.now()) throw new OAuthError("invalid_grant", "Refresh token has expired");
  if (record.clientId !== input.client.clientId) throw new OAuthError("invalid_grant", "Refresh token was issued to another client");
  const expectedResource = mcpResourceUrl(origin);
  if (normalizeResource(record.resource) !== normalizeResource(expectedResource)) {
    throw new OAuthError("invalid_target", "Refresh token is not valid for this MCP endpoint");
  }
  if (input.resource && normalizeResource(input.resource) !== normalizeResource(record.resource)) {
    throw new OAuthError("invalid_target", "resource parameter does not match the token");
  }
  return issueTokenPair(store, {
    userId: record.userId,
    clientId: record.clientId,
    scope: record.scope,
    resource: record.resource,
  });
}

export async function verifyMcpAccessToken(
  store: CloudBlobStore,
  token: string,
  origin: string
): Promise<VerifiedAccessToken | null> {
  if (!token) return null;
  const tokenPath = oauthAccessTokenPath(hashOAuthValue(token));
  const record = await store.getJson<OAuthTokenRecord>(tokenPath);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    await store.delete([tokenPath]);
    return null;
  }
  if (normalizeResource(record.resource) !== normalizeResource(mcpResourceUrl(origin))) return null;
  if (!record.scope.split(/\s+/).includes(MCP_READ_SCOPE)) return null;
  return {
    userId: record.userId,
    clientId: record.clientId,
    scope: record.scope,
    resource: record.resource,
  };
}

export async function authenticateOAuthClient(
  store: CloudBlobStore,
  input: {
    readonly authorizationHeader: string | null;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }
): Promise<OAuthClientRecord> {
  let clientId = input.clientId?.trim() ?? "";
  let clientSecret = input.clientSecret ?? "";
  const header = input.authorizationHeader?.trim();
  if (header?.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
      const separator = decoded.indexOf(":");
      if (separator >= 0) {
        clientId = safeDecodeURIComponent(decoded.slice(0, separator));
        clientSecret = safeDecodeURIComponent(decoded.slice(separator + 1));
      }
    } catch {
      throw new OAuthError("invalid_client", "Malformed client credentials", 401);
    }
  }
  if (!clientId) throw new OAuthError("invalid_client", "client_id is required", 401);
  const client = await resolveOAuthClient(store, clientId);
  if (client.secretHash) {
    if (!clientSecret || !constantTimeEqual(hashOAuthValue(clientSecret), client.secretHash)) {
      throw new OAuthError("invalid_client", "Client authentication failed", 401);
    }
  }
  return client;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.hash) return false;
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

export function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const registeredUrl = new URL(registered);
    const requestedUrl = new URL(requested);
    return registeredUrl.protocol === "http:"
      && requestedUrl.protocol === "http:"
      && isLoopbackHost(registeredUrl.hostname)
      && isLoopbackHost(requestedUrl.hostname)
      && registeredUrl.hostname === requestedUrl.hostname
      && registeredUrl.pathname === requestedUrl.pathname
      && registeredUrl.search === requestedUrl.search;
  } catch {
    return false;
  }
}

export function parseOAuthError(error: unknown): OAuthError {
  if (error instanceof OAuthError) return error;
  if (error instanceof Error && /Invalid|required|must|Unknown|Malformed/i.test(error.message)) {
    return new OAuthError("invalid_request", error.message, 400);
  }
  return new OAuthError("server_error", "OAuth request failed", 500);
}

async function resolveClientMetadataDocument(clientId: string): Promise<OAuthClientRecord> {
  const cached = clientMetadataCache.get(clientId);
  if (cached && cached.expiresAt > Date.now()) return cached.client;
  if (!isValidClientMetadataUrl(clientId)) {
    throw new OAuthError("invalid_client", "Client ID metadata URL is invalid");
  }
  let response: Response;
  try {
    response = await fetch(clientId, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
  } catch {
    throw new OAuthError("invalid_client", "Unable to fetch client metadata document", 400);
  }
  if (!response.ok) throw new OAuthError("invalid_client", "Client metadata document returned an error", 400);
  let document: unknown;
  try {
    document = await response.json();
  } catch {
    throw new OAuthError("invalid_client", "Client metadata document is not valid JSON", 400);
  }
  if (!isRecord(document)) throw new OAuthError("invalid_client", "Client metadata document is invalid");
  if (document.client_id !== clientId) {
    throw new OAuthError("invalid_client", "Client metadata document client_id does not match its URL");
  }
  if (typeof document.client_name !== "string" || !document.client_name.trim() || document.client_name.length > 200) {
    throw new OAuthError("invalid_client", "Client metadata document is missing a valid client_name");
  }
  // CIMD documents advertise the client's supported methods (sometimes alongside the legacy
  // singular preference). Choose the strongest method this authorization server supports.
  // Fantassist supports public CIMD clients only, so "none" must be among the offered methods.
  const supportedMethods = parseCimdAuthMethods(document);
  if (!supportedMethods.includes("none")) {
    throw new OAuthError("invalid_client", "Fantassist only supports public CIMD clients with token_endpoint_auth_method=none");
  }
  const redirectUris = parseRedirectUris(document.redirect_uris, "invalid_client");
  const grantTypes = parseStringArray(document.grant_types);
  if (grantTypes && !grantTypes.includes("authorization_code")) {
    throw new OAuthError("invalid_client", "Client must support the authorization_code grant");
  }
  const client: OAuthClientRecord = {
    clientId,
    // CIMD metadata is self-asserted; identify the client by the host that controls the document.
    clientName: new URL(clientId).host,
    redirectUris,
    tokenEndpointAuthMethod: "none",
    source: "cimd",
    createdAt: new Date().toISOString(),
  };
  clientMetadataCache.set(clientId, { expiresAt: Date.now() + CLIENT_METADATA_CACHE_MS, client });
  return client;
}

async function issueTokenPair(
  store: CloudBlobStore,
  input: { readonly userId: string; readonly clientId: string; readonly scope: string; readonly resource: string }
): Promise<OAuthTokenResponse> {
  const accessToken = randomOAuthValue(32);
  const refreshToken = randomOAuthValue(48);
  const now = Date.now();
  const base = {
    userId: input.userId,
    clientId: input.clientId,
    scope: input.scope,
    resource: input.resource,
    createdAt: new Date(now).toISOString(),
  };
  await store.putJson(oauthAccessTokenPath(hashOAuthValue(accessToken)), {
    ...base,
    expiresAt: now + ACCESS_TOKEN_TTL_SECONDS * 1000,
  } satisfies OAuthTokenRecord);
  await store.putJson(oauthRefreshTokenPath(hashOAuthValue(refreshToken)), {
    ...base,
    expiresAt: now + REFRESH_TOKEN_TTL_SECONDS * 1000,
  } satisfies OAuthTokenRecord);
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: input.scope,
  };
}

function parseStoredClientRecord(raw: unknown): OAuthClientRecord {
  if (!isRecord(raw)) throw new OAuthError("invalid_client", "Stored OAuth client is invalid", 500);
  if (typeof raw.clientId !== "string" || !raw.clientId || typeof raw.clientName !== "string") {
    throw new OAuthError("invalid_client", "Stored OAuth client is invalid", 500);
  }
  if (!Array.isArray(raw.redirectUris) || raw.redirectUris.some((uri) => typeof uri !== "string" || !isValidRedirectUri(uri))) {
    throw new OAuthError("invalid_client", "Stored OAuth client redirect URIs are invalid", 500);
  }
  const authMethod = parseTokenEndpointAuthMethod(raw.tokenEndpointAuthMethod);
  if (typeof raw.tokenEndpointAuthMethod !== "string") {
    throw new OAuthError("invalid_client", "Stored OAuth client auth method is invalid", 500);
  }
  return {
    clientId: raw.clientId,
    clientName: raw.clientName,
    redirectUris: raw.redirectUris as string[],
    tokenEndpointAuthMethod: authMethod,
    ...(typeof raw.secretHash === "string" ? { secretHash: raw.secretHash } : {}),
    source: raw.source === "cimd" ? "cimd" : "dcr",
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
  };
}

function parseRedirectUris(value: unknown, errorCode = "invalid_redirect_uri"): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    throw new OAuthError(errorCode, "redirect_uris must contain between 1 and 20 URLs");
  }
  const uris: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > 2048 || !isValidRedirectUri(item)) {
      throw new OAuthError(errorCode, "redirect_uris must contain valid HTTPS or loopback URLs");
    }
    if (!uris.includes(item)) uris.push(item);
  }
  return uris;
}

function parseStringArray(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new OAuthError("invalid_client_metadata", "Expected an array of strings");
  }
  return value as string[];
}

function parseCimdAuthMethods(document: Record<string, unknown>): string[] {
  const methods = document.token_endpoint_auth_methods_supported;
  if (methods !== undefined) {
    if (!Array.isArray(methods) || methods.some((method) => typeof method !== "string")) {
      throw new OAuthError("invalid_client", "Client metadata document has invalid token_endpoint_auth_methods_supported");
    }
    return methods as string[];
  }
  const singular = document.token_endpoint_auth_method;
  if (singular === undefined) return ["none"];
  if (typeof singular !== "string") {
    throw new OAuthError("invalid_client", "Client metadata document has an invalid token_endpoint_auth_method");
  }
  return [singular];
}

function parseTokenEndpointAuthMethod(value: unknown): TokenEndpointAuthMethod {
  if (value === undefined || value === "none") return "none";
  if (value === "client_secret_post" || value === "client_secret_basic") return value;
  throw new OAuthError("invalid_client_metadata", "Unsupported token_endpoint_auth_method");
}

function isSafeOpaqueClientId(clientId: string): boolean {
  try {
    requireSafeId(clientId);
    return true;
  } catch {
    return false;
  }
}

function isClientMetadataUrl(value: string): boolean {
  return /^https:\/\//i.test(value) || /^http:\/\//i.test(value);
}

function isValidClientMetadataUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.username || url.password || url.hash || url.search) return false;
    if (url.pathname === "/" || url.pathname.length < 2) return false;
    if (isLoopbackHost(url.hostname) || isPrivateIpLiteral(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function isPrivateIpLiteral(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "0.0.0.0" || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.")) return true;
  const match = /^172\.(\d+)\./.exec(host);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
}

function normalizeResource(value: string): string {
  return value.replace(/\/+$/, "");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
