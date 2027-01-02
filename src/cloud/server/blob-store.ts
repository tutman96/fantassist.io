import { del, get, list, put } from "@vercel/blob";

import { blobAccess } from "./config";

export interface CloudBlobEntry {
  readonly pathname: string;
  readonly size: number;
}

export interface CloudBlobReadOptions {
  /** Allow CDN caching for immutable blobs; mutable objects must keep the default origin read. */
  readonly cache?: boolean;
}

export interface CloudBlobStore {
  putBytes(pathname: string, bytes: Uint8Array, contentType: string, options?: { readonly ttlDays?: number }): Promise<void>;
  putJson(pathname: string, value: unknown): Promise<void>;
  getBytes(pathname: string, options?: CloudBlobReadOptions): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null>;
  getJson<T>(pathname: string): Promise<T | null>;
  list(prefix: string): Promise<readonly CloudBlobEntry[]>;
  delete(pathnames: readonly string[]): Promise<void>;
}

export function createVercelBlobStore(): CloudBlobStore {
  const access = blobAccess();
  const getBytes = async (
    pathname: string,
    options?: CloudBlobReadOptions
  ): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> => {
    const result = await get(pathname, { access, useCache: options?.cache ?? false });
    if (!result) return null;
    if (result.statusCode === 304 || !result.stream) return null;
    const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
    return { bytes, contentType: result.blob.contentType || "application/octet-stream" };
  };
  return {
    async putBytes(pathname, bytes, contentType, options) {
      await put(pathname, Buffer.from(bytes), {
        access,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType,
        cacheControlMaxAge: 60,
        ...(options?.ttlDays ? { ttlDays: options.ttlDays } : {}),
      });
    },
    async putJson(pathname, value) {
      await put(pathname, JSON.stringify(value), {
        access,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        cacheControlMaxAge: 60,
      });
    },
    getBytes,
    async getJson<T>(pathname: string): Promise<T | null> {
      const result = await getBytes(pathname);
      if (!result) return null;
      try {
        return JSON.parse(new TextDecoder().decode(result.bytes)) as T;
      } catch {
        throw new Error(`Cloud object '${pathname}' contains invalid JSON`);
      }
    },
    async list(prefix) {
      const entries: CloudBlobEntry[] = [];
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        for (const blob of page.blobs) entries.push({ pathname: blob.pathname, size: blob.size });
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return entries;
    },
    async delete(pathnames) {
      const unique = [...new Set(pathnames)];
      for (let index = 0; index < unique.length; index += 100) {
        await del(unique.slice(index, index + 100));
      }
    },
  };
}
