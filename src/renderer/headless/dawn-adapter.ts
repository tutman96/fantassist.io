import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { Device } from "@vgpu/core";
import type { CreateDeviceOptions, VGPUAdapter } from "@vgpu/core";

interface WebGPUModule {
  readonly create: (flags: readonly string[]) => GPU;
  readonly globals: Record<string, unknown>;
}

const LAVAPIPE_RELEASE_TAG = "lavapipe-v25.0.7-vgpu.1";
const LAVAPIPE_VERSION = "25.0.7";
const LAVAPIPE_ARCHIVE_SHA256: Record<string, string> = {
  x64: "8c97d7b8b9ac1598dbedf30f23cdf37eb6ae5f2b062e38b7d8bb7d84549a5b82",
  arm64: "eac1477d6404af2d63fc08104e980d0cbbf657470c966a0bc638099c00d3dcac",
};

let webgpuPromise: Promise<WebGPUModule> | null = null;
let softwareRendererPromise: Promise<void> | null = null;
let dawnGpu: GPU | undefined;

async function ensureSoftwareVulkan(): Promise<void> {
  if (process.platform !== "linux") return;
  if (process.env.VK_ICD_FILENAMES || process.env.VK_DRIVER_FILES) return;
  if (!softwareRendererPromise) {
    softwareRendererPromise = installLavapipe().catch((error) => {
      softwareRendererPromise = null;
      throw error;
    });
  }
  await softwareRendererPromise;
}

async function installLavapipe(): Promise<void> {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const expectedHash = LAVAPIPE_ARCHIVE_SHA256[arch];
  if (!expectedHash) throw new Error(`The portable software WebGPU renderer is not available for linux/${arch}`);
  const directory = path.join("/tmp", `fantassist-lavapipe-${LAVAPIPE_VERSION}-linux-${arch}`);
  const icdPath = path.join(directory, "lvp_icd.json");
  const libraryPath = path.join(directory, "libvulkan_lvp.so");
  const cached = await Promise.all([access(icdPath).then(() => true, () => false), access(libraryPath).then(() => true, () => false)]);
  if (!cached.every(Boolean)) {
    const archiveName = `mesa-lavapipe-${LAVAPIPE_VERSION}-linux-${arch}.tar.gz`;
    let archive: Buffer;
    try {
      archive = await readFile(path.join(process.cwd(), "vendor", "lavapipe", archiveName));
    } catch {
      const url = `https://github.com/vercel-labs/vgpu/releases/download/${LAVAPIPE_RELEASE_TAG}/${archiveName}`;
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Software renderer download failed with HTTP ${response.status}`);
      archive = Buffer.from(await response.arrayBuffer());
    }
    const actualHash = createHash("sha256").update(archive).digest("hex");
    if (actualHash !== expectedHash) throw new Error("Software renderer archive checksum did not match");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await extractLavapipeArchive(gunzipSync(archive), directory);
  }
  process.env.VK_ICD_FILENAMES = icdPath;
  delete process.env.VK_DRIVER_FILES;
}

async function extractLavapipeArchive(archive: Uint8Array, directory: string): Promise<void> {
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const size = Number.parseInt(readTarString(header, 124, 12).replace(/\0/g, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156] ?? 0);
    offset += 512;
    if (!Number.isFinite(size) || size < 0) throw new Error("Software renderer archive contains an invalid tar entry");
    if (type === "0" || type === "\0") {
      const fullName = prefix ? `${prefix}/${name}` : name;
      const fileName = path.basename(fullName);
      if (fileName !== "libvulkan_lvp.so" && fileName !== "lvp_icd.json") {
        throw new Error(`Software renderer archive contains unexpected file '${fullName}'`);
      }
      await writeFile(
        path.join(directory, fileName),
        archive.subarray(offset, offset + size),
        { mode: fileName === "libvulkan_lvp.so" ? 0o755 : 0o600 }
      );
    }
    offset += Math.ceil(size / 512) * 512;
  }
}

function readTarString(header: Uint8Array, offset: number, length: number): string {
  return new TextDecoder().decode(header.subarray(offset, offset + length)).replace(/\0.*$/, "");
}

async function loadWebGPU(): Promise<WebGPUModule> {
  if (!webgpuPromise) {
    webgpuPromise = import("webgpu").then((imported) => {
      const candidate = ((imported as unknown as { default?: unknown }).default ?? imported) as WebGPUModule;
      if (typeof candidate.create !== "function" || !candidate.globals) {
        throw new Error("The webgpu module did not expose Dawn globals");
      }
      Object.assign(globalThis, candidate.globals);
      return candidate;
    });
  }
  return webgpuPromise;
}

function dawnFlags(): string[] {
  const envFlags = process.env.VGPU_DAWN_FLAGS?.split(/\s+/).filter(Boolean);
  return envFlags && envFlags.length > 0 ? envFlags : [];
}

function getDawnGPU(webgpu: WebGPUModule): GPU {
  if (!dawnGpu) dawnGpu = webgpu.create(dawnFlags());
  return dawnGpu;
}

export function createDawnNodeAdapter(): VGPUAdapter {
  return {
    async requestDevice(options: CreateDeviceOptions = {}): Promise<Device> {
      await ensureSoftwareVulkan();
      const webgpu = await loadWebGPU();
      const gpu = getDawnGPU(webgpu);
      const adapter = await gpu.requestAdapter({
        ...(options.powerPreference ? { powerPreference: options.powerPreference } : {}),
      } as GPURequestAdapterOptions);
      if (!adapter) {
        throw new Error(
          `No WebGPU adapter available for Dawn flags [${dawnFlags().join(",") || "default"}]. ` +
          "On Linux, check Vulkan/EGL libraries and VK_ICD_FILENAMES."
        );
      }
      const device = await adapter.requestDevice({
        ...(options.requiredFeatures ? { requiredFeatures: options.requiredFeatures } : {}),
        ...(options.requiredLimits ? { requiredLimits: options.requiredLimits } : {}),
      });
      if (options.label) device.label = options.label;
      return new Device(device, adapter.info ?? null);
    },
  };
}
