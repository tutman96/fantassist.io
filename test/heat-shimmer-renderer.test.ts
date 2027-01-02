import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { SceneDocument, HeatShimmerEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("heat shimmer shader samples the background scene and warps it with evolving noise", async () => {
  const shader = (await loadSceneShaders()).heatShimmer.wgsl;
  assert.match(shader, /textureSampleLevel\(scene, texture_sampler/);
  assert.match(shader, /polygon_edge_distance/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /procedural_gradient_noise/);
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /params\.intensity/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /shore_/);
});

const HEAT_SHIMMER: HeatShimmerEffect = {
  id: "heat-shimmer",
  kind: "heat-shimmer",
  name: "Heat Shimmer",
  visible: true,
  vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
  seed: 5521,
  color: { r: 255, g: 232, b: 196 },
  opacity: 0.82,
  intensity: 0.62,
  speed: 0.42,
  scale: 2.4,
  turbulence: 0.68,
};

function shimmerScene(color = HEAT_SHIMMER.color, update: Partial<HeatShimmerEffect> = {}) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [
      ...base.layers.filter((layer) => layer.type === "assets"),
      {
        id: "effects",
        name: "Effects",
        type: "effects",
        visible: true,
        effects: [{ ...HEAT_SHIMMER, color, ...update }],
      },
      ...base.layers.filter((layer) => layer.type === "fog"),
    ],
  });
}

function withoutEffects(scene: SceneDocument) {
  return freezeSceneDocument({ ...scene, layers: scene.layers.filter((layer) => layer.type !== "effects") });
}

function updateShimmer(scene: ReturnType<typeof shimmerScene>, update: Partial<HeatShimmerEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "heat-shimmer" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

function channelDelta(pixels: Uint8Array, baseline: Uint8Array, offset: number) {
  return Math.max(
    Math.abs(pixels[offset]! - baseline[offset]!),
    Math.abs(pixels[offset + 1] - baseline[offset + 1]),
    Math.abs(pixels[offset + 2] - baseline[offset + 2]),
  );
}

test("heat shimmer deterministically warps the composed map inside its polygon", { timeout: 60_000 }, async () => {
  const scene = shimmerScene({ r: 255, g: 255, b: 255 });
  const baselineScene = withoutEffects(scene);
  const size = [512, 288] as const;
  const render = (sceneToRender: SceneDocument, time: number) => renderHeadlessScene({
    adapter: "auto", profile: "output", size, time, scene: sceneToRender,
  });
  const baseline = await render(baselineScene, 2.2);
  const first = await render(scene, 2.2);
  const repeated = await render(scene, 2.2);
  const later = await render(scene, 3.4);
  assert.equal(digest(first.pixels), digest(repeated.pixels));
  assert.notEqual(digest(first.pixels), digest(later.pixels));
  assert.notEqual(digest(first.pixels), digest(baseline.pixels));

  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  let insideChanged = 0;
  let outsideChanged = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const difference = channelDelta(first.pixels, baseline.pixels, offset);
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (contained) {
      if (difference > 2) insideChanged++;
    } else if (difference > 1) {
      outsideChanged++;
    }
  }
  assert.ok(insideChanged > 800, `${insideChanged} pixels inside the polygon should be refracted`);
  assert.equal(outsideChanged, 0);
});

test("heat shimmer leaves pure black areas unchanged and supports authored color", { timeout: 60_000 }, async () => {
  const white = shimmerScene({ r: 255, g: 255, b: 255 });
  const warm = shimmerScene();
  const baseline = await renderHeadlessScene({
    adapter: "auto", profile: "output", size: [256, 144], time: 2.2, scene: withoutEffects(white),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const whitePixels = await renderHeadlessScene({ ...options, scene: white });
  const warmPixels = await renderHeadlessScene({ ...options, scene: warm });
  assert.notEqual(digest(whitePixels.pixels), digest(warmPixels.pixels));
  let blackPatches = 0;
  let coloredPixels = 0;
  let warmth = 0;
  for (let offset = 0; offset < whitePixels.pixels.length; offset += 4) {
    if (Math.max(baseline.pixels[offset]!, baseline.pixels[offset + 1], baseline.pixels[offset + 2]) <= 4) {
      if (channelDelta(whitePixels.pixels, baseline.pixels, offset) > 2) blackPatches++;
    } else if (channelDelta(warmPixels.pixels, whitePixels.pixels, offset) > 0) {
      coloredPixels++;
      warmth += (warmPixels.pixels[offset]! - whitePixels.pixels[offset]!)
        - (warmPixels.pixels[offset + 2]! - whitePixels.pixels[offset + 2]!);
    }
  }
  assert.equal(blackPatches, 0, "white heat shimmer should not paint over black/fog areas");
  assert.ok(coloredPixels > 500, `${coloredPixels} map pixels should reflect the warm authored tint`);
  assert.ok(warmth > 500, `warm tint should shift map pixels toward red (${warmth})`);
});

test("heat shimmer supports intensity, speed, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = shimmerScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const calm = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { intensity: 0.1 }) });
  const strong = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { intensity: 1 }) });
  assert.notEqual(digest(calm.pixels), digest(strong.pixels));
  const slow = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { speed: 0.1 }) });
  const fast = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { speed: 1.1 }) });
  assert.notEqual(digest(slow.pixels), digest(fast.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const smooth = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateShimmer(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(smooth.pixels), digest(wild.pixels));
});

test("heat shimmer updates live parameters and fades resources in and out", { timeout: 60_000 }, async () => {
  const complete = shimmerScene();
  const effectLayer = complete.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const effect = effectLayer.effects[0]!;
  const initial = freezeSceneDocument({
    ...complete,
    layers: complete.layers.map((layer) => layer.id === effectLayer.id ? { ...effectLayer, effects: [] } : layer),
  });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "heat-shimmer-lifecycle" });
  const destination = target(gpu, { size: [256, 144], format: "rgba8unorm" });
  try {
    const executor = createSceneExecutor(
      gpu, destination, createRenderPlan("output"), await loadSceneShaders(),
      { kind: "output", table: initial.table, display: DEFAULT_DISPLAY }, engine.getSnapshot(),
    );
    await executor.prewarm();
    await executor.render(0);
    const baseline = await destination.color.read({ mipLevel: 0, region: "all" });
    assert.equal(engine.dispatch({ type: "effect.insert", layerId: effectLayer.id, effect }).ok, true);
    await executor.replaceEffects(engine.getSnapshot());
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0);
    assert.equal(digest(await destination.color.read({ mipLevel: 0, region: "all" })), digest(baseline));
    await executor.render(0.12);
    const entering = await destination.color.read({ mipLevel: 0, region: "all" });
    await executor.render(0.24);
    const full = await destination.color.read({ mipLevel: 0, region: "all" });
    assert.notEqual(digest(entering), digest(baseline));
    assert.notEqual(digest(full), digest(entering));
    assert.equal(executor.effectResourceCount, 1);
    assert.deepEqual(await executor.effectEmissionDiagnostics(), []);

    const changed = { ...effect, color: { r: 198, g: 230, b: 255 }, intensity: 0.25, scale: 4.5, speed: 0.65, turbulence: 0.3 };
    assert.equal(engine.dispatch({ type: "effect.update", layerId: effectLayer.id, effectId: effect.id, effect: changed }).ok, true);
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.24);
    assert.notEqual(digest(await destination.color.read({ mipLevel: 0, region: "all" })), digest(full));

    assert.equal(engine.dispatch({ type: "effect.update", layerId: effectLayer.id, effectId: effect.id, effect: { ...changed, visible: false } }).ok, true);
    await executor.replaceEffects(engine.getSnapshot());
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.36);
    assert.equal(executor.effectResourceCount, 1);
    await executor.render(0.54);
    assert.equal(executor.effectResourceCount, 0);
    assert.equal(executor.hasAnimationDemand(), false);
  } finally {
    engine.dispose();
    gpu.dispose();
  }
});
