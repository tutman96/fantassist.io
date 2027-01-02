import type { CloudBlobEntry, CloudBlobStore } from "../../src/cloud/server/blob-store";

interface StoredBlob {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export class MemoryCloudBlobStore implements CloudBlobStore {
  private readonly blobs = new Map<string, StoredBlob>();

  async putBytes(pathname: string, bytes: Uint8Array, contentType: string): Promise<void> {
    this.blobs.set(pathname, { bytes: Uint8Array.from(bytes), contentType });
  }

  async putJson(pathname: string, value: unknown): Promise<void> {
    await this.putBytes(pathname, new TextEncoder().encode(JSON.stringify(value)), "application/json");
  }

  async getBytes(
    pathname: string,
    _options?: { readonly cache?: boolean }
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> {
    const blob = this.blobs.get(pathname);
    if (!blob) return null;
    return { bytes: Uint8Array.from(blob.bytes), contentType: blob.contentType };
  }

  async getJson<T>(pathname: string): Promise<T | null> {
    const blob = await this.getBytes(pathname);
    if (!blob) return null;
    return JSON.parse(new TextDecoder().decode(blob.bytes)) as T;
  }

  async list(prefix: string): Promise<readonly CloudBlobEntry[]> {
    return [...this.blobs.entries()]
      .filter(([pathname]) => pathname.startsWith(prefix))
      .map(([pathname, blob]) => ({ pathname, size: blob.bytes.byteLength }))
      .sort((a, b) => a.pathname.localeCompare(b.pathname));
  }

  async delete(pathnames: readonly string[]): Promise<void> {
    for (const pathname of pathnames) this.blobs.delete(pathname);
  }

  names(): readonly string[] {
    return [...this.blobs.keys()].sort();
  }
}
