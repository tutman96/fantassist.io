import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseFont } from "opentype.js";
import sharp from "sharp";
import { init } from "vgpu/node";
import type { NodeGpu } from "vgpu/node";

import {
  campaignAssetPath,
  campaignPreviewPath,
  isSafeCloudId,
  parseCloudPreviewResolution,
  sceneIdFromKey,
} from "../contracts";
import { renderHeadlessScene } from "@/renderer/headless/headless-scene";
import { createDawnNodeAdapter } from "@/renderer/headless/dawn-adapter";
import { browserSceneShaders } from "@/renderer/vgpu/browser-shaders";
import { createFallbackImageUpload } from "@/renderer/image-texture";
import type { MediaTextureUpload } from "@/renderer/image-texture";
import { applyAssetVisibilityMetadata, projectV1Scene } from "@/persistence/v1/scene-adapter";
import { decodeV1Scene } from "@/persistence/v1/scene-codec";
import type { CloudBlobStore } from "./blob-store";
import { getUserCloudCampaignManifest, getUserCloudScene } from "./campaigns";
import { DEFAULT_DISPLAY } from "@/engine/table-camera";
import type { SceneDocument, SceneLight } from "@/engine/scene-document";
import { compileProjection, gridToTargetPx } from "@/renderer/projection";

export type ScenePreviewMode = "player" | "dm";

let previewGpuPromise: Promise<NodeGpu> | null = null;
let previewRenderQueue: Promise<void> = Promise.resolve();

function acquirePreviewGpu(): Promise<NodeGpu> {
  if (!previewGpuPromise) {
    previewGpuPromise = init({ adapter: createDawnNodeAdapter(), label: "fantassist-scene-preview" }).catch((error) => {
      previewGpuPromise = null;
      throw error;
    });
  }
  return previewGpuPromise;
}

function withPreviewGpu<T>(task: (gpu: NodeGpu) => Promise<T>, gpuPromise?: Promise<NodeGpu>): Promise<T> {
  const run = previewRenderQueue.then(async () => {
    const gpu = await (gpuPromise ?? acquirePreviewGpu());
    if (gpu.disposed) throw new Error("The shared scene preview GPU is not available");
    return task(gpu);
  });
  previewRenderQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** Releases the warm preview GPU; intended for tests and graceful process shutdown. */
export async function disposeSharedScenePreviewGpu(): Promise<void> {
  const pending = previewGpuPromise;
  previewGpuPromise = null;
  if (!pending) return;
  const gpu = await pending.catch(() => null);
  gpu?.dispose();
}

export interface ScenePreviewResult {
  readonly png: Uint8Array;
  readonly sceneKey: string;
  readonly sceneName: string;
  readonly campaignId: string;
  readonly campaignName: string;
  readonly resolution: ReturnType<typeof parseCloudPreviewResolution>;
  readonly showGrid: boolean;
  readonly mode: ScenePreviewMode;
  readonly showWalls: boolean;
  readonly showLights: boolean;
  readonly showFogBoundaries: boolean;
  readonly showCoordinates: boolean;
}

export async function renderCloudScenePreview(input: {
  readonly store: CloudBlobStore;
  readonly userId: string;
  readonly sceneKey: string;
  readonly resolution?: string;
  readonly showGrid?: boolean;
  readonly mode?: ScenePreviewMode;
  readonly showWalls?: boolean;
  readonly showLights?: boolean;
  readonly showFogBoundaries?: boolean;
  readonly showCoordinates?: boolean;
  readonly adapter?: "auto" | "hardware" | "software";
}): Promise<ScenePreviewResult> {
  const { store, userId, sceneKey } = input;
  const resolution = parseCloudPreviewResolution(input.resolution);
  const slash = sceneKey.indexOf("/");
  if (slash <= 0) throw new Error("sceneKey must use the campaignId/sceneId format");
  const campaignId = sceneKey.slice(0, slash);
  if (!isSafeCloudId(campaignId)) throw new Error("sceneKey contains an invalid campaign id");
  sceneIdFromKey(campaignId, sceneKey);

  const [manifest, sceneBytes] = await Promise.all([
    getUserCloudCampaignManifest(store, userId, campaignId),
    getUserCloudScene(store, userId, campaignId, sceneKey),
  ]);
  if (!manifest) throw new Error("This campaign is not stored in the cloud");
  const sceneEntry = manifest.scenes.find((scene) => scene.key === sceneKey);
  if (!sceneEntry) throw new Error("This scene is not stored in the cloud");
  if (!sceneBytes) throw new Error("This scene is not stored in the cloud");
  const sceneId = sceneIdFromKey(campaignId, sceneKey);

  const scene = decodeV1Scene(sceneBytes);
  if (scene.id !== sceneKey) throw new Error("Cloud scene is internally inconsistent");
  const document = applyAssetVisibilityMetadata(
    projectV1Scene(scene),
    sceneEntry.assetVisibility
  );
  const mode = input.mode ?? "player";
  const showWalls = input.showWalls ?? mode === "dm";
  const showLights = input.showLights ?? mode === "dm";
  const showFogBoundaries = input.showFogBoundaries ?? mode === "dm";
  const showCoordinates = input.showCoordinates ?? false;
  const showGrid = input.showGrid ?? (mode === "dm" ? true : document.table.displayGrid);
  const cacheKey = createHash("sha256").update(JSON.stringify({
    renderer: "mcp-scene-preview-v4",
    scene: sceneEntry,
    assets: manifest.assets,
    resolution: resolution.label,
    showGrid,
    mode,
    showWalls,
    showLights,
    showFogBoundaries,
    showCoordinates,
  })).digest("hex");
  const cachePath = campaignPreviewPath(userId, campaignId, sceneId, cacheKey);
  const cached = await store.getBytes(cachePath, { cache: true });
  if (cached) {
    return {
      png: cached.bytes,
      sceneKey,
      sceneName: sceneEntry.name,
      campaignId,
      campaignName: manifest.campaign.name,
      resolution,
      showGrid,
      mode,
      showWalls,
      showLights,
      showFogBoundaries,
      showCoordinates,
    };
  }

  const lightCount = document.layers.reduce((total, layer) => total + (layer.type === "fog" ? layer.lightSources.length : 0), 0);
  const effectCount = document.layers.reduce((total, layer) => total + (layer.type === "effects" ? layer.effects.length : 0), 0);
  const maxInternalPixels = lightCount >= 3 || effectCount >= 3
    ? 480 * 270
    : lightCount > 0 || effectCount > 0
      ? 960 * 540
      : 1280 * 720;
  const renderScale = Math.max(1, Math.sqrt((resolution.width * resolution.height) / maxInternalPixels));
  const renderWidth = Math.max(64, Math.round(resolution.width / renderScale));
  const renderHeight = Math.max(64, Math.round(resolution.height / renderScale));
  const display = {
    resolutionPx: { width: renderWidth, height: renderHeight },
    diagonalInches: DEFAULT_DISPLAY.diagonalInches,
  };

  const manifestAssets = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  const activeAssetIds = new Set<string>();
  for (const layer of document.layers) {
    if (layer.type !== "assets" || !layer.visible) continue;
    for (const assetId of layer.assetIds) activeAssetIds.add(assetId);
  }
  const renderProjection = compileProjection({ kind: "output", table: document.table, display }, {
    width: renderWidth,
    height: renderHeight,
  });
  const maxAssetDimension = Math.min(3840, Math.max(renderWidth, renderHeight));
  const startedGpu = acquirePreviewGpu();
  void startedGpu.catch(() => undefined);
  const uploads = await mapWithConcurrency(document.assets, 4, async (asset): Promise<MediaTextureUpload> => {
    const entry = manifestAssets.get(asset.id);
    if (!asset.visible || !activeAssetIds.has(asset.id) || !entry || asset.type !== "image") {
      return createFallbackImageUpload();
    }
    const bytes = await store.getBytes(campaignAssetPath(userId, campaignId, entry.key));
    if (!bytes) return createFallbackImageUpload();
    const footprint = Math.hypot(asset.transform.width, asset.transform.height) * renderProjection.pixelsPerGrid;
    const assetDimension = Math.min(maxAssetDimension, Math.max(32, Math.ceil(footprint * 1.25)));
    return await createImageUpload(bytes.bytes, bytes.contentType, assetDimension) ?? createFallbackImageUpload();
  });

  const rendered = await withPreviewGpu((gpu) => renderHeadlessScene({
    gpu,
    display,
    profile: "output",
    scene: document,
    shaders: browserSceneShaders,
    showGrid,
    ...(mode === "dm" ? { fogOpacity: 0.42 } : {}),
    size: [renderWidth, renderHeight],
    time: 0,
    uploads,
  }), startedGpu);
  const overlaySvg = showWalls || showLights || showFogBoundaries || showCoordinates
    ? buildPreviewOverlaySvg({
        document,
        resolution,
        showWalls,
        showLights,
        showFogBoundaries,
        showCoordinates,
      })
    : null;
  let image = sharp(Buffer.from(rendered.pixels), {
    raw: { width: renderWidth, height: renderHeight, channels: 4 },
  });
  if (renderWidth !== resolution.width || renderHeight !== resolution.height) {
    image = image.resize(resolution.width, resolution.height, { kernel: "lanczos3" });
  }
  if (overlaySvg) {
    image = image.composite([{
      input: Buffer.from(overlaySvg, "utf8"),
      top: 0,
      left: 0,
      blend: "over",
    }]);
  }
  const png = await image.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();
  const pngBytes = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
  await store.putBytes(cachePath, pngBytes, "image/png", { ttlDays: 30 });

  return {
    png: pngBytes,
    sceneKey,
    sceneName: sceneEntry.name,
    campaignId,
    campaignName: manifest.campaign.name,
    resolution,
    showGrid,
    mode,
    showWalls,
    showLights,
    showFogBoundaries,
    showCoordinates,
  };
}

function buildPreviewOverlaySvg(input: {
  readonly document: SceneDocument;
  readonly resolution: { readonly width: number; readonly height: number };
  readonly showWalls: boolean;
  readonly showLights: boolean;
  readonly showFogBoundaries: boolean;
  readonly showCoordinates: boolean;
}): string {
  const { document, resolution } = input;
  const display = {
    resolutionPx: { width: resolution.width, height: resolution.height },
    diagonalInches: DEFAULT_DISPLAY.diagonalInches,
  };
  const projection = compileProjection({ kind: "output", table: document.table, display }, {
    width: resolution.width,
    height: resolution.height,
  });
  const width = resolution.width;
  const height = resolution.height;
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`];
  const px = (point: { readonly x: number; readonly y: number }) => gridToTargetPx(point, projection);
  const labelSize = Math.max(10, Math.min(16, Math.round(projection.pixelsPerGrid * 0.3)));
  const strokeWidth = Math.max(1.5, Math.min(4, projection.pixelsPerGrid * 0.06));

  if (input.showCoordinates) {
    const step = projection.pixelsPerGrid >= 64 ? 1 : projection.pixelsPerGrid >= 34 ? 2 : 5;
    const minX = Math.ceil(projection.tableMinGrid.x);
    const maxX = Math.floor(projection.tableMaxGrid.x);
    const minY = Math.ceil(projection.tableMinGrid.y);
    const maxY = Math.floor(projection.tableMaxGrid.y);
    const coordinateSize = Math.max(9, labelSize - 2);
    for (let x = minX; x <= maxX; x += 1) {
      if (x % step !== 0) continue;
      const topLeft = px({ x, y: projection.tableMinGrid.y });
      const topY = Math.max(12, topLeft.y - 5);
      if (topLeft.x >= 0 && topLeft.x <= width) {
        appendFontText(parts, { text: String(x), x: topLeft.x, y: topY, size: coordinateSize, fill: "#f8fafc", anchor: "middle", outline: 3 });
      }
    }
    for (let y = minY; y <= maxY; y += 1) {
      if (y % step !== 0) continue;
      const topLeft = px({ x: projection.tableMinGrid.x, y });
      const leftX = Math.max(12, topLeft.x - 6);
      if (topLeft.y >= 0 && topLeft.y <= height) {
        appendFontText(parts, { text: String(y), x: leftX, y: topLeft.y + 4, size: coordinateSize, fill: "#f8fafc", anchor: "middle", outline: 3 });
      }
    }
  }

  if (input.showWalls) {
    for (const layer of document.layers) {
      if (layer.type !== "markers" || !layer.visible) continue;
      for (const marker of layer.markers) {
        const point = px(marker.position);
        const color = `rgb(${marker.color.r}, ${marker.color.g}, ${marker.color.b})`;
        const dash = marker.visionEnabled ? "" : ` stroke-dasharray="4 4" opacity="0.55"`;
        if (document.livePlay.active && marker.visionEnabled) {
          parts.push(`<circle cx="${roundSvg(point.x)}" cy="${roundSvg(point.y)}" r="${roundSvg(document.livePlay.visionRadius * projection.pixelsPerGrid)}" fill="none" stroke="${color}" stroke-width="${roundSvg(Math.max(1, strokeWidth * 0.5))}" stroke-dasharray="6 6" opacity="0.5" />`);
        }
        parts.push(`<circle cx="${roundSvg(point.x)}" cy="${roundSvg(point.y)}" r="${roundSvg(Math.max(5, strokeWidth * 2.2))}" fill="${color}" stroke="#0f172a" stroke-width="${roundSvg(Math.max(1.5, strokeWidth * 0.6))}"${dash} />`);
        parts.push(`<circle cx="${roundSvg(point.x)}" cy="${roundSvg(point.y)}" r="${roundSvg(Math.max(1.5, strokeWidth * 0.7))}" fill="#ffffff" />`);
        appendOverlayLabel(parts, [marker.position], px, marker.name, color, labelSize);
      }
    }
  }

  for (const layer of document.layers) {
    if (layer.type !== "fog") continue;
    if (input.showFogBoundaries) {
      for (const polygon of layer.fogPolygons) {
        const points = polygon.vertices.map(px).map((point) => `${roundSvg(point.x)},${roundSvg(point.y)}`).join(" ");
        const dash = polygon.visibleOnTable ? "" : ` stroke-dasharray="8 5"`;
        if (points) {
          parts.push(`<polygon points="${points}" fill="rgba(217,70,239,0.12)" stroke="#d946ef" stroke-width="${roundSvg(strokeWidth)}"${dash} />`);
        }
        if (polygon.name) appendOverlayLabel(parts, polygon.vertices, px, polygon.name, "#f5d0fe", labelSize);
      }
      for (const polygon of layer.fogClearPolygons) {
        const points = polygon.vertices.map(px).map((point) => `${roundSvg(point.x)},${roundSvg(point.y)}`).join(" ");
        const dash = polygon.visibleOnTable ? "" : ` stroke-dasharray="8 5"`;
        if (points) {
          parts.push(`<polygon points="${points}" fill="rgba(56,189,248,0.10)" stroke="#38bdf8" stroke-width="${roundSvg(strokeWidth)}"${dash} />`);
        }
        if (polygon.name) appendOverlayLabel(parts, polygon.vertices, px, polygon.name, "#bae6fd", labelSize);
      }
    }
    if (input.showWalls) {
      for (const wall of layer.obstructionPolygons) {
        const points = wall.vertices.map(px).map((point) => `${roundSvg(point.x)},${roundSvg(point.y)}`).join(" ");
        const kind = wall.kind ?? "wall";
        const openable = kind === "door" || kind === "portcullis";
        const open = openable && wall.open === true;
        const stroke = !wall.visibleOnTable
          ? "#94a3b8"
          : kind === "window"
            ? "#38bdf8"
            : openable
              ? open ? "#34d399" : "#fb7185"
              : "#f59e0b";
        const dash = !wall.visibleOnTable
          ? ` stroke-dasharray="8 5"`
          : open
            ? ` stroke-dasharray="10 5"`
            : "";
        if (points) {
          parts.push(`<polyline points="${points}" fill="none" stroke="${stroke}" stroke-width="${roundSvg(strokeWidth + 1)}" stroke-linecap="round" stroke-linejoin="round"${dash} />`);
          for (const vertex of wall.vertices) {
            const point = px(vertex);
            parts.push(`<circle cx="${roundSvg(point.x)}" cy="${roundSvg(point.y)}" r="${roundSvg(Math.max(2, strokeWidth * 0.6))}" fill="${stroke}" />`);
          }
        }
        if (wall.name) appendOverlayLabel(parts, wall.vertices, px, wall.name, openable ? (open ? "#a7f3d0" : "#fecdd3") : "#fde68a", labelSize);
      }
    }
    if (input.showLights) {
      for (const light of layer.lightSources) drawLightOverlay(parts, light, px, projection.pixelsPerGrid, labelSize);
    }
  }

  const legend: string[] = [];
  if (input.showWalls) legend.push("#f59e0b", "Walls & markers");
  if (input.showFogBoundaries) {
    legend.push("#d946ef", "Fog");
    legend.push("#38bdf8", "Clear");
  }
  if (input.showLights) legend.push("#fde047", "Lights");
  if (input.showCoordinates) legend.push("#f8fafc", "Coords");
  if (legend.length > 0) {
    const rowHeight = 18;
    const rows = legend.length / 2;
    const boxWidth = 112;
    const boxHeight = rows * rowHeight + 12;
    const x = width - boxWidth - 12;
    const y = 12;
    parts.push(`<rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}" fill="rgba(2,6,23,0.78)" stroke="rgba(148,163,184,0.45)" stroke-width="1" rx="4" />`);
    for (let index = 0; index < legend.length; index += 2) {
      const color = legend[index]!;
      const label = legend[index + 1]!;
      const cy = y + 14 + (index / 2) * rowHeight;
      parts.push(`<line x1="${x + 8}" y1="${cy}" x2="${x + 26}" y2="${cy}" stroke="${color}" stroke-width="3" />`);
      appendFontText(parts, { text: label, x: x + 32, y: cy + 4, size: 11, fill: "#e2e8f0", anchor: "start", outline: 0 });
    }
  }
  parts.push("</svg>");
  return parts.join("");
}

function drawLightOverlay(
  parts: string[],
  light: SceneLight,
  project: (point: { readonly x: number; readonly y: number }) => { readonly x: number; readonly y: number },
  pixelsPerGrid: number,
  labelSize: number
): void {
  const center = project(light.position);
  const brightRadius = Math.max(0, light.brightLightDistance * pixelsPerGrid);
  const dimRadius = Math.max(0, light.dimLightDistance * pixelsPerGrid);
  if (dimRadius > 0) {
    parts.push(`<circle cx="${roundSvg(center.x)}" cy="${roundSvg(center.y)}" r="${roundSvg(dimRadius)}" fill="none" stroke="rgba(250,204,21,0.75)" stroke-width="2" stroke-dasharray="7 6" />`);
  }
  if (brightRadius > 0) {
    parts.push(`<circle cx="${roundSvg(center.x)}" cy="${roundSvg(center.y)}" r="${roundSvg(brightRadius)}" fill="none" stroke="#fef08a" stroke-width="2.5" />`);
  }
  parts.push(`<circle cx="${roundSvg(center.x)}" cy="${roundSvg(center.y)}" r="4" fill="#fef08a" stroke="#020617" stroke-width="1.5" />`);
  if (light.name) {
    appendFontText(parts, { text: light.name, x: center.x + 8, y: center.y - 8, size: labelSize, fill: "#fef9c3", anchor: "start", outline: 3 });
  }
}

function appendOverlayLabel(
  parts: string[],
  vertices: readonly { readonly x: number; readonly y: number }[],
  project: (point: { readonly x: number; readonly y: number }) => { readonly x: number; readonly y: number },
  label: string,
  color: string,
  labelSize: number
): void {
  if (vertices.length === 0) return;
  const projected = vertices.map(project);
  const x = projected.reduce((sum, point) => sum + point.x, 0) / projected.length;
  const y = projected.reduce((sum, point) => sum + point.y, 0) / projected.length;
  appendFontText(parts, { text: label, x, y, size: labelSize, fill: color, anchor: "middle", outline: 3 });
}

let previewFont: ReturnType<typeof parseFont> | null | undefined;

function getPreviewFont(): ReturnType<typeof parseFont> | null {
  if (previewFont !== undefined) return previewFont;
  try {
    const bytes = readFileSync(path.join(process.cwd(), "vendor", "fonts", "JetBrainsMono-Regular.ttf"));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    previewFont = parseFont(buffer);
  } catch {
    previewFont = null;
  }
  return previewFont;
}

function appendFontText(
  parts: string[],
  input: {
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly size: number;
    readonly fill: string;
    readonly anchor: "start" | "middle";
    readonly outline: number;
  }
): void {
  if (!input.text) return;
  const font = getPreviewFont();
  if (!font) {
    const anchor = input.anchor === "middle" ? "middle" : "start";
    parts.push(`<text x="${roundSvg(input.x)}" y="${roundSvg(input.y)}" text-anchor="${anchor}" font-family="monospace" font-size="${input.size}" fill="${input.fill}">${escapeSvgText(input.text)}</text>`);
    return;
  }
  const width = font.getAdvanceWidth(input.text, input.size);
  const startX = input.anchor === "middle" ? input.x - width / 2 : input.x;
  const data = font.getPath(input.text, startX, input.y, input.size).toPathData(2);
  if (!data) return;
  if (input.outline > 0) {
    parts.push(`<path d="${data}" fill="#020617" stroke="#020617" stroke-width="${roundSvg(input.outline)}" stroke-linejoin="round" />`);
  }
  parts.push(`<path d="${data}" fill="${input.fill}" />`);
}

function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function roundSvg(value: number): string {
  return String(Math.round(value * 100) / 100);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(Math.max(concurrency, 1), items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function createImageUpload(bytes: Uint8Array, _contentType: string, maxDimension: number): Promise<MediaTextureUpload | null> {
  try {
    const { data, info } = await sharp(Buffer.from(bytes), { failOn: "none" })
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width < 1 || info.height < 1 || info.channels !== 4) return null;
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const width = info.width;
    const height = info.height;
    return {
      width,
      height,
      upload(gpu, texture) {
        gpu.gpu.queue.writeTexture(
          { texture: texture.gpu },
          pixels,
          { bytesPerRow: width * 4, rowsPerImage: height },
          [width, height, 1]
        );
      },
      dispose() {},
    };
  } catch {
    return null;
  }
}
