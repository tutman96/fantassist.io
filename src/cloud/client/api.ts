import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

import type {
  CloudCampaignManifest,
  CloudCampaignSummary,
  CloudSessionResponse,
  CloudUser,
} from "../contracts";

export async function fetchCloudSession(): Promise<CloudSessionResponse> {
  return requestJson<CloudSessionResponse>("/api/auth/session");
}

export async function beginCloudRegistration(): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return requestJson<PublicKeyCredentialCreationOptionsJSON>("/api/auth/register/options", { method: "POST" });
}

export async function finishCloudRegistration(response: RegistrationResponseJSON): Promise<CloudUser> {
  const result = await requestJson<{ readonly user: CloudUser }>("/api/auth/register/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response }),
  });
  return result.user;
}

export async function beginCloudLogin(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return requestJson<PublicKeyCredentialRequestOptionsJSON>("/api/auth/login/options", { method: "POST" });
}

export async function finishCloudLogin(response: AuthenticationResponseJSON): Promise<CloudUser> {
  const result = await requestJson<{ readonly user: CloudUser }>("/api/auth/login/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response }),
  });
  return result.user;
}

export async function logoutCloud(): Promise<void> {
  await requestJson<{ readonly ok: boolean }>("/api/auth/logout", { method: "POST" });
}

export async function listCloudCampaigns(): Promise<readonly CloudCampaignSummary[]> {
  const result = await requestJson<{ readonly campaigns: readonly CloudCampaignSummary[] }>("/api/cloud/campaigns");
  return result.campaigns;
}

export async function fetchCloudManifest(campaignId: string): Promise<CloudCampaignManifest | null> {
  const response = await fetch(cloudCampaignUrl(campaignId), { credentials: "same-origin", cache: "no-store" });
  if (response.status === 404) return null;
  const body = await readJson(response);
  return (body as { readonly manifest: CloudCampaignManifest }).manifest;
}

export class CloudManifestConflictError extends Error {
  constructor(message = "The campaign changed in the cloud while syncing. Retry the sync.") {
    super(message);
    this.name = "CloudManifestConflictError";
  }
}

export async function putCloudManifest(
  campaignId: string,
  manifest: CloudCampaignManifest,
  expectedUpdatedAt?: string | null
): Promise<CloudCampaignManifest> {
  const result = await requestJson<{ readonly manifest: CloudCampaignManifest }>(cloudCampaignUrl(campaignId), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      manifest,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    }),
  });
  return result.manifest;
}

export async function deleteCloudCampaign(campaignId: string): Promise<void> {
  await requestJson<{ readonly ok: boolean }>(cloudCampaignUrl(campaignId), { method: "DELETE" });
}

export async function putCloudScene(campaignId: string, sceneKey: string, bytes: Uint8Array): Promise<void> {
  const url = `${cloudCampaignUrl(campaignId)}/scenes?key=${encodeURIComponent(sceneKey)}`;
  const response = await fetch(url, {
    method: "PUT",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "content-type": "application/octet-stream" },
    body: Uint8Array.from(bytes).buffer,
  });
  await readJson(response);
}

export async function fetchCloudScene(campaignId: string, sceneKey: string): Promise<Uint8Array> {
  const url = `${cloudCampaignUrl(campaignId)}/scenes?key=${encodeURIComponent(sceneKey)}`;
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) await readJson(response);
  return new Uint8Array(await response.arrayBuffer());
}

export async function fetchCloudAsset(
  campaignId: string,
  assetKey: string
): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }> {
  const response = await fetch(
    `${cloudCampaignUrl(campaignId)}/assets/${encodeURIComponent(assetKey)}`,
    { credentials: "same-origin", cache: "no-store" }
  );
  if (!response.ok) await readJson(response);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") || "application/octet-stream",
  };
}

function cloudCampaignUrl(campaignId: string): string {
  return `/api/cloud/campaigns/${encodeURIComponent(campaignId)}`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  return await readJson(response) as T;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
      ? body.error
      : `Cloud request failed (${response.status})`;
    if (response.status === 409) throw new CloudManifestConflictError(message);
    throw new Error(message);
  }
  return body;
}
