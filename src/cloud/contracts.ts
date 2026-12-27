export const CLOUD_MANIFEST_SCHEMA = 1;
export const MAX_CLOUD_SCENE_BYTES = 16 * 1024 * 1024;
export const MAX_CLOUD_ASSET_BYTES = 512 * 1024 * 1024;
export const DEFAULT_PREVIEW_RESOLUTION = "1920x1080";
const MIN_PREVIEW_DIMENSION = 64;
const MAX_PREVIEW_DIMENSION = 3840;
const MAX_PREVIEW_PIXELS = 3840 * 2160;

const ROOT = "fantassist";
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,2048}$/;

export interface CloudUser {
  readonly id: string;
}

export interface CloudSessionResponse {
  readonly user: CloudUser | null;
  readonly cloudConfigured: boolean;
  readonly message?: string;
}

export interface CloudSceneEntry {
  readonly key: string;
  readonly name: string;
  readonly version: number;
  readonly size: number;
  readonly assetVisibility?: Readonly<Record<string, boolean>>;
}

export interface CloudAssetEntry {
  readonly id: string;
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
  readonly name?: string;
}

export interface CloudCampaignManifest {
  readonly schema: typeof CLOUD_MANIFEST_SCHEMA;
  readonly campaign: {
    readonly id: string;
    readonly name: string;
  };
  readonly updatedAt: string;
  readonly scenes: readonly CloudSceneEntry[];
  readonly assets: readonly CloudAssetEntry[];
}

export interface CloudCampaignSummary {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string;
  readonly scenes: readonly CloudSceneSummary[];
  readonly sceneCount: number;
  readonly assetCount: number;
  readonly totalBytes: number;
}

export interface CloudSceneSummary {
  readonly key: string;
  readonly name: string;
  readonly version: number;
}

export function isSafeCloudId(value: string): boolean {
  return SAFE_ID.test(value) && value !== "." && value !== "..";
}

export interface CloudPreviewResolution {
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

export function parseCloudPreviewResolution(value: string | undefined): CloudPreviewResolution {
  const raw = value?.trim() || DEFAULT_PREVIEW_RESOLUTION;
  const match = /^(\d+)x(\d+)$/i.exec(raw);
  if (!match) throw new Error("resolution must use the format WIDTHxHEIGHT, for example 1920x1080");
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < MIN_PREVIEW_DIMENSION || height < MIN_PREVIEW_DIMENSION
    || width > MAX_PREVIEW_DIMENSION || height > MAX_PREVIEW_DIMENSION) {
    throw new Error(`resolution must be between ${MIN_PREVIEW_DIMENSION} and ${MAX_PREVIEW_DIMENSION} pixels per side`);
  }
  if (width * height > MAX_PREVIEW_PIXELS) {
    throw new Error("resolution is too large; the maximum preview size is 3840x2160 pixels");
  }
  return { width, height, label: `${width}x${height}` };
}

export function isCredentialFileName(value: string): boolean {
  return BASE64URL.test(value);
}

export function encodeBase64UrlBytes(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += alphabet[first >> 2];
    output += alphabet[((first & 3) << 4) | ((second ?? 0) >> 4)];
    if (second !== undefined) output += alphabet[((second & 15) << 2) | ((third ?? 0) >> 6)];
    if (third !== undefined) output += alphabet[third & 63];
  }
  return output;
}

export function decodeBase64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lookup = new Map<string, number>();
  for (let index = 0; index < alphabet.length; index += 1) lookup.set(alphabet[index]!, index);
  const clean = value.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(clean)) throw new Error("Invalid base64url value");
  const output: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of clean) {
    const digit = lookup.get(character);
    if (digit === undefined) throw new Error("Invalid base64url value");
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(output);
}

export function encodeBase64UrlText(text: string): string {
  return encodeBase64UrlBytes(new TextEncoder().encode(text));
}

export function campaignAssetKey(assetId: string): string {
  return encodeBase64UrlText(assetId);
}

export function sceneIdFromKey(campaignId: string, key: string): string {
  const prefix = `${campaignId}/`;
  if (!key.startsWith(prefix)) throw new Error(`Scene key '${key}' does not belong to campaign '${campaignId}'`);
  const sceneId = key.slice(prefix.length);
  if (!isSafeCloudId(sceneId)) throw new Error(`Invalid scene key '${key}'`);
  return sceneId;
}

export function authUserPath(userId: string): string {
  return `${ROOT}/auth/users/${requireSafeId(userId)}.json`;
}

export function credentialIndexPath(credentialId: string): string {
  if (!BASE64URL.test(credentialId)) throw new Error("Invalid credential id");
  return `${ROOT}/auth/credentials/${credentialId}.json`;
}

export function oauthClientPath(clientId: string): string {
  return `${ROOT}/oauth/clients/${requireSafeId(clientId)}.json`;
}

export function oauthCodePath(codeHash: string): string {
  if (!isCredentialFileName(codeHash)) throw new Error("Invalid OAuth code hash");
  return `${ROOT}/oauth/codes/${codeHash}.json`;
}

export function oauthAccessTokenPath(tokenHash: string): string {
  if (!isCredentialFileName(tokenHash)) throw new Error("Invalid access token hash");
  return `${ROOT}/oauth/access/${tokenHash}.json`;
}

export function oauthRefreshTokenPath(tokenHash: string): string {
  if (!isCredentialFileName(tokenHash)) throw new Error("Invalid refresh token hash");
  return `${ROOT}/oauth/refresh/${tokenHash}.json`;
}

export function userCampaignsPrefix(userId: string): string {
  return `${ROOT}/users/${requireSafeId(userId)}/campaigns/`;
}

export function mcpIdempotencyPath(userId: string, keyHash: string): string {
  if (!/^[a-f0-9]{64}$/.test(keyHash)) throw new Error("Invalid idempotency key hash");
  return `${ROOT}/users/${requireSafeId(userId)}/mcp-idempotency/${keyHash}.json`;
}

export function mcpUploadPath(userId: string, uploadId: string): string {
  if (!BASE64URL.test(uploadId) || uploadId.length > 128) throw new Error("Invalid upload id");
  return `${ROOT}/users/${requireSafeId(userId)}/mcp-uploads/${uploadId}.json`;
}

export function campaignPrefix(userId: string, campaignId: string): string {
  return `${userCampaignsPrefix(userId)}${requireSafeId(campaignId)}/`;
}

export function campaignManifestPath(userId: string, campaignId: string): string {
  return `${campaignPrefix(userId, campaignId)}manifest.json`;
}

export function campaignScenePath(userId: string, campaignId: string, sceneId: string): string {
  return `${campaignPrefix(userId, campaignId)}scenes/${requireSafeId(sceneId)}.bin`;
}

export function campaignAssetPath(userId: string, campaignId: string, assetKey: string): string {
  if (!BASE64URL.test(assetKey)) throw new Error("Invalid asset key");
  return `${campaignPrefix(userId, campaignId)}assets/${assetKey}`;
}

export function campaignPreviewPath(userId: string, campaignId: string, sceneId: string, cacheKey: string): string {
  if (!/^[a-f0-9]{64}$/.test(cacheKey)) throw new Error("Invalid preview cache key");
  return `${campaignPrefix(userId, campaignId)}previews/${requireSafeId(sceneId)}/${cacheKey}.png`;
}

export function parseCloudCampaignManifest(value: unknown, expectedCampaignId?: string): CloudCampaignManifest {
  if (!isRecord(value)) throw new Error("Campaign manifest must be an object");
  if (value.schema !== CLOUD_MANIFEST_SCHEMA) throw new Error("Unsupported campaign manifest schema");
  if (!isRecord(value.campaign)) throw new Error("Campaign manifest is missing campaign metadata");
  const campaignId = readString(value.campaign.id, "campaign id", 128);
  if (!isSafeCloudId(campaignId)) throw new Error("Campaign manifest has an invalid campaign id");
  if (expectedCampaignId !== undefined && campaignId !== expectedCampaignId) {
    throw new Error("Campaign manifest id does not match the request");
  }
  const name = readString(value.campaign.name, "campaign name", 120);
  const updatedAt = readString(value.updatedAt, "updatedAt", 64);
  if (Number.isNaN(Date.parse(updatedAt))) throw new Error("Campaign manifest updatedAt is invalid");
  if (!Array.isArray(value.scenes)) throw new Error("Campaign manifest scenes must be an array");
  if (!Array.isArray(value.assets)) throw new Error("Campaign manifest assets must be an array");
  if (value.scenes.length > 10_000 || value.assets.length > 50_000) throw new Error("Campaign manifest is too large");

  const sceneKeys = new Set<string>();
  const scenes = value.scenes.map((candidate, index): CloudSceneEntry => {
    if (!isRecord(candidate)) throw new Error(`Scene entry ${index} is invalid`);
    const key = readString(candidate.key, "scene key", 256);
    sceneIdFromKey(campaignId, key);
    if (sceneKeys.has(key)) throw new Error(`Duplicate scene key '${key}'`);
    sceneKeys.add(key);
    const sceneName = readString(candidate.name, "scene name", 120);
    const version = readInteger(candidate.version, "scene version");
    const size = readInteger(candidate.size, "scene size");
    if (size > MAX_CLOUD_SCENE_BYTES) throw new Error(`Scene '${key}' exceeds the cloud size limit`);
    const assetVisibility = readAssetVisibility(candidate.assetVisibility);
    return assetVisibility
      ? { key, name: sceneName, version, size, assetVisibility }
      : { key, name: sceneName, version, size };
  });

  const assetIds = new Set<string>();
  const assetKeys = new Set<string>();
  const assets = value.assets.map((candidate, index): CloudAssetEntry => {
    if (!isRecord(candidate)) throw new Error(`Asset entry ${index} is invalid`);
    const id = readString(candidate.id, "asset id", 256);
    const key = readString(candidate.key, "asset key", 512);
    if (key !== campaignAssetKey(id)) throw new Error(`Asset '${id}' has an invalid cloud key`);
    if (assetIds.has(id) || assetKeys.has(key)) throw new Error(`Duplicate asset '${id}'`);
    assetIds.add(id);
    assetKeys.add(key);
    const contentType = readString(candidate.contentType, "asset content type", 200);
    const size = readInteger(candidate.size, "asset size");
    if (size > MAX_CLOUD_ASSET_BYTES) throw new Error(`Asset '${id}' exceeds the cloud size limit`);
    const assetName = candidate.name === undefined ? undefined : readString(candidate.name, "asset name", 200).trim() || undefined;
    return assetName ? { id, key, contentType, size, name: assetName } : { id, key, contentType, size };
  });

  return {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name },
    updatedAt,
    scenes,
    assets,
  };
}

export function manifestBlobPathnames(userId: string, manifest: CloudCampaignManifest): Set<string> {
  const paths = new Set<string>([
    campaignManifestPath(userId, manifest.campaign.id),
  ]);
  for (const scene of manifest.scenes) {
    paths.add(campaignScenePath(userId, manifest.campaign.id, sceneIdFromKey(manifest.campaign.id, scene.key)));
  }
  for (const asset of manifest.assets) {
    paths.add(campaignAssetPath(userId, manifest.campaign.id, asset.key));
  }
  return paths;
}

export function summarizeCloudManifest(manifest: CloudCampaignManifest): CloudCampaignSummary {
  return {
    id: manifest.campaign.id,
    name: manifest.campaign.name,
    updatedAt: manifest.updatedAt,
    scenes: manifest.scenes.map((scene) => ({
      key: scene.key,
      name: scene.name,
      version: scene.version,
    })),
    sceneCount: manifest.scenes.length,
    assetCount: manifest.assets.length,
    totalBytes: manifest.scenes.reduce((sum, scene) => sum + scene.size, 0)
      + manifest.assets.reduce((sum, asset) => sum + asset.size, 0),
  };
}

export function requireSafeId(value: string): string {
  if (!isSafeCloudId(value)) throw new Error(`Invalid cloud identifier '${value}'`);
  return value;
}

function readString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) throw new Error(`Invalid ${label}`);
  return trimmed;
}

function readInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}

function readAssetVisibility(value: unknown): Readonly<Record<string, boolean>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("Invalid asset visibility metadata");
  const entries = Object.entries(value);
  if (entries.length > 100_000) throw new Error("Asset visibility metadata is too large");
  const output: Record<string, boolean> = {};
  for (const [key, visible] of entries) {
    if (typeof key !== "string" || key.length > 256 || typeof visible !== "boolean") {
      throw new Error("Invalid asset visibility metadata");
    }
    output[key] = visible;
  }
  return output;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
