export class CloudNotConfiguredError extends Error {
  constructor(message = "Cloud sync is not configured on this deployment. Connect a private Vercel Blob store and set FANTASSIST_AUTH_SECRET.") {
    super(message);
    this.name = "CloudNotConfiguredError";
  }
}

export function blobAccess(): "public" | "private" {
  return process.env.NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS === "public" ? "public" : "private";
}

export function isCloudStoreConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

export function isCloudConfigured(): boolean {
  return isCloudStoreConfigured() && resolveAuthSecret() !== null;
}

export function requireCloudConfiguration(): { readonly access: "public" | "private" } {
  if (!isCloudConfigured()) throw new CloudNotConfiguredError();
  return { access: blobAccess() };
}

export function resolveAuthSecret(): string | null {
  const configured = process.env.FANTASSIST_AUTH_SECRET?.trim();
  if (configured) return configured;
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (blobToken) return blobToken;
  if (process.env.NODE_ENV !== "production") return "fantassist-local-development-auth-secret";
  return null;
}

export function requireAuthSecret(): string {
  const secret = resolveAuthSecret();
  if (!secret) throw new CloudNotConfiguredError("Cloud authentication requires FANTASSIST_AUTH_SECRET.");
  return secret;
}
