import { performance } from "node:perf_hooks";

import { init, target } from "vgpu/node";
import type { NodeGpu } from "vgpu/node";
import type { VGPUAdapter } from "@vgpu/core";
import type { NodeAdapterMode } from "@vgpu/adapter-node";

import { createSceneEngine } from "@/engine/scene-engine";
import { SAMPLE_ASSET_ID } from "@/engine/scene-document";
import type { SceneDocument } from "@/engine/scene-document";
import {
  DEFAULT_DISPLAY,
  DEFAULT_TABLE_CAMERA,
  fitTableCamera,
  getTableBounds,
  normalizeDisplayConfiguration,
} from "@/engine/table-camera";
import type { DisplayConfiguration, TableCamera } from "@/engine/table-camera";
import type { MediaTextureUpload } from "@/renderer/image-texture";
import type { RenderView } from "@/renderer/projection";
import { createRenderPlan } from "@/renderer/render-plan";
import type { RenderProfile } from "@/renderer/scene-renderer";
import { createSceneExecutor } from "@/renderer/vgpu/scene-executor";
import type { SceneShaders } from "@/renderer/vgpu/scene-shaders";

export interface HeadlessRenderOptions {
  readonly adapter?: NodeAdapterMode | VGPUAdapter;
  /** Reuse an existing GPU device so repeated preview renders share pipeline caches. */
  readonly gpu?: NodeGpu;
  readonly display?: Partial<DisplayConfiguration>;
  readonly iterations?: number;
  readonly profile: RenderProfile;
  readonly showGrid?: boolean;
  readonly fogOpacity?: number;
  readonly shaders: SceneShaders;
  readonly size: readonly [number, number];
  readonly time: number;
  readonly selectSampleAsset?: boolean;
  readonly scene?: SceneDocument;
  readonly uploads?: readonly MediaTextureUpload[];
}

export interface HeadlessRenderResult {
  readonly pixels: Uint8Array;
  readonly diagnostics: {
    readonly adapter: { readonly mode: NodeAdapterMode; readonly name: string; readonly type: "gpu" | "cpu" };
    readonly size: readonly [number, number];
    readonly profile: RenderProfile;
    readonly time: number;
    readonly passes: readonly string[];
    readonly lightFormat: "rgba16float";
    readonly sampleCount: 4;
    readonly timingMethod: "cpu-wall-clock";
    readonly renderCount: number;
    readonly timingsMs: {
      readonly compile: number;
      readonly frame: number;
      readonly frameP50: number;
      readonly frameP95: number;
      readonly readback: number;
    };
    readonly estimatedTargetMemoryBytes: number;
    readonly projection: {
      readonly display: DisplayConfiguration;
      readonly table: TableCamera;
    };
  };
}

export async function renderHeadlessScene(options: HeadlessRenderOptions): Promise<HeadlessRenderResult> {
  const ownsGpu = options.gpu === undefined;
  const gpu = options.gpu ?? await init({ adapter: options.adapter ?? "auto", label: "fantassist-headless" });
  const output = target(gpu, { size: options.size, format: "rgba8unorm", label: "headless-output" });
  const engine = createSceneEngine(options.scene);
  let executor: ReturnType<typeof createSceneExecutor> | undefined;
  try {
    const snapshot = engine.getSnapshot();
    const table = snapshot.scene.table ?? DEFAULT_TABLE_CAMERA;
    const display = normalizeDisplayConfiguration(options.display ?? DEFAULT_DISPLAY);
    const plan = createRenderPlan(options.profile, {
      showGrid: options.showGrid ?? (options.profile === "editor" ? true : table.displayGrid),
      ...(options.fogOpacity !== undefined ? { fogOpacity: options.fogOpacity } : {}),
    });
    const viewportCss = { width: options.size[0], height: options.size[1] };
    const view: RenderView = options.profile === "editor"
      ? {
          kind: "editor",
          camera: fitTableCamera(getTableBounds(table, display), viewportCss),
          viewportCss,
          table,
          display,
        }
      : { kind: "output", table, display };
    if (options.selectSampleAsset) engine.dispatch({ type: "selection.set", assetId: SAMPLE_ASSET_ID });
    executor = createSceneExecutor(gpu, output, plan, options.shaders, view, engine.getSnapshot(), options.uploads);
    const compileStart = performance.now();
    await executor.prewarm();
    const compile = performance.now() - compileStart;
    const frameSamples: number[] = [];
    const iterations = options.iterations ?? 1;
    for (let index = 0; index < iterations; index++) {
      const frameStart = performance.now();
      await executor.render(options.time);
      frameSamples.push(performance.now() - frameStart);
    }
    const sortedSamples = [...frameSamples].sort((a, b) => a - b);
    const percentile = (value: number) =>
      sortedSamples[Math.max(Math.ceil(sortedSamples.length * value) - 1, 0)];
    const readbackStart = performance.now();
    const pixels = await output.color.read({ mipLevel: 0, region: "all" });
    const readback = performance.now() - readbackStart;
    return {
      pixels,
      diagnostics: {
        adapter: {
          mode: typeof options.adapter === "string" ? options.adapter : "auto",
          name: gpu.adapter.name,
          type: gpu.adapter.type,
        },
        size: options.size,
        profile: options.profile,
        time: options.time,
        passes: plan.passes,
        lightFormat: executor.lightFormat,
        sampleCount: executor.sampleCount,
        timingMethod: "cpu-wall-clock",
        renderCount: iterations,
        timingsMs: {
          compile,
          frame: frameSamples.reduce((total, sample) => total + sample, 0) / frameSamples.length,
          frameP50: percentile(0.5),
          frameP95: percentile(0.95),
          readback,
        },
        estimatedTargetMemoryBytes: executor.estimatedTargetBytes,
        projection: { display, table },
      },
    };
  } finally {
    try {
      executor?.dispose();
    } finally {
      try {
        (output as { destroy?: () => void }).destroy?.();
      } finally {
        engine.dispose();
        if (ownsGpu) gpu.dispose();
      }
    }
  }
}
