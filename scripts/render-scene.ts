import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PNG } from "pngjs";
import type { NodeAdapterMode } from "@vgpu/adapter-node";

import type { DisplayConfiguration } from "../src/engine/table-camera";
import type { MediaTextureUpload } from "../src/renderer/image-texture";
import type { RenderProfile } from "../src/renderer/scene-renderer";
import type { SceneDocument } from "../src/engine/scene-document";
import { loadSceneShaders } from "./load-scene-shaders";
import {
  renderHeadlessScene as renderHeadlessSceneCore,
  type HeadlessRenderOptions as HeadlessRenderCoreOptions,
  type HeadlessRenderResult,
} from "../src/renderer/headless/headless-scene";

export type { HeadlessRenderResult };

export interface HeadlessRenderOptions extends Omit<HeadlessRenderCoreOptions, "shaders"> {
  readonly shaders?: HeadlessRenderCoreOptions["shaders"];
  readonly adapter: NodeAdapterMode;
  readonly display?: Partial<DisplayConfiguration>;
  readonly iterations?: number;
  readonly profile: RenderProfile;
  readonly showGrid?: boolean;
  readonly size: readonly [number, number];
  readonly time: number;
  readonly selectSampleAsset?: boolean;
  readonly scene?: SceneDocument;
  readonly uploads?: readonly MediaTextureUpload[];
}

export async function renderHeadlessScene(options: HeadlessRenderOptions): Promise<HeadlessRenderResult> {
  return renderHeadlessSceneCore({
    ...options,
    shaders: options.shaders ?? await loadSceneShaders(),
  });
}

function parseArguments(args: readonly string[]) {
  const value = (name: string) => {
    const index = args.indexOf(name);
    return index < 0 ? undefined : args[index + 1];
  };
  const performanceMode = args.includes("--performance");
  const sizeValue = value("--size") ?? (performanceMode ? "3840x2160" : "640x360");
  const sizeMatch = /^(\d+)x(\d+)$/.exec(sizeValue);
  if (!sizeMatch) throw new Error(`Invalid --size '${sizeValue}', expected WIDTHxHEIGHT`);
  const width = Number(sizeMatch[1]);
  const height = Number(sizeMatch[2]);
  if (width < 1 || height < 1 || width > 8192 || height > 8192) {
    throw new Error("--size dimensions must be between 1 and 8192");
  }
  const scene = value("--scene") ?? "spike";
  if (scene !== "spike") throw new Error(`Unknown scene '${scene}'`);
  const profile = value("--profile") ?? "output";
  if (profile !== "editor" && profile !== "output") throw new Error(`Invalid --profile '${profile}'`);
  const adapter = value("--adapter") ?? (process.platform === "linux" ? "software" : "auto");
  if (adapter !== "auto" && adapter !== "hardware" && adapter !== "software") {
    throw new Error(`Invalid --adapter '${adapter}'`);
  }
  const time = Number(value("--time") ?? "0");
  if (!Number.isFinite(time)) throw new Error("--time must be finite");
  return {
    adapter: adapter as NodeAdapterMode,
    iterations: performanceMode ? 20 : 1,
    profile: profile as RenderProfile,
    size: [width, height] as const,
    time,
    out: resolve(value("--out") ?? "artifacts/dynamic-lighting.png"),
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const result = await renderHeadlessScene(options);
  await mkdir(dirname(options.out), { recursive: true });
  const png = new PNG({ width: options.size[0], height: options.size[1] });
  png.data.set(result.pixels);
  await writeFile(options.out, PNG.sync.write(png));
  const diagnosticsPath = options.out.replace(/\.png$/i, "") + ".json";
  await writeFile(diagnosticsPath, JSON.stringify(result.diagnostics, null, 2) + "\n");
  console.log(JSON.stringify({ image: options.out, diagnostics: diagnosticsPath, ...result.diagnostics }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
