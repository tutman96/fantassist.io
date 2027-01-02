import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { HeatShimmerEffect, LavaPoolEffect, SceneDocument, RgbShiftEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("rgb shift shader samples separate channels in hash-driven glitch bands", async () => {
  const shader = (await loadSceneShaders()).rgbShift.wgsl;
  assert.match(shader, /textureSampleLevel\(scene, texture_sampler, uv_red/);
  assert.match(shader, /textureSampleLevel\(scene, texture_sampler, uv_center/);
  assert.match(shader, /textureSampleLevel\(scene, texture_sampler, uv_blue/);
  assert.match(shader, /polygon_edge_distance/);
  assert.match(shader, /glitch_hash/);
  assert.match(shader, /floor\(phase \* 16\.0\)/);
  assert.match(shader, /let tear_x =/);
  assert.match(shader, /let tear_y =/);
  assert.match(shader, /vertical_mode/);
  assert.match(shader, /vertical_direction/);
  assert.match(shader, /params\.intensity/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /procedural_fbm3|procedural_curl2|atan2/);
});

const RGB_SHIFT: RgbShiftEffect = {
  id: "rgb-shift",
  kind: "rgb-shift",
  name: "RGB Shift",
  visible: true,
  vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
  seed: 5521,
  color: { r: 255, g: 255, b: 255 },
  opacity: 0.9,
  intensity: 0.74,
  speed: 0.54,
  scale: 2.2,
  turbulence: 0.74,
};

const HEAT_SHIMMER: HeatShimmerEffect = {
  id: "heat-shimmer",
  kind: "heat-shimmer",
  name: "Heat Shimmer",
  visible: true,
  vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
  seed: 8291,
  color: { r: 255, g: 232, b: 196 },
  opacity: 0.82,
  intensity: 0.62,
  speed: 0.42,
  scale: 2.4,
  turbulence: 0.68,
};

function shiftScene(color = RGB_SHIFT.color, update: Partial<RgbShiftEffect> = {}, extra: readonly ("heat-shimmer")[] = []) {
  const base = createSampleSceneDocument();
  const effects = [
    { ...RGB_SHIFT, color, ...update },
    ...extra.map(() => HEAT_SHIMMER),
  ];
  return freezeSceneDocument({
    ...base,
    layers: [
      ...base.layers.filter((layer) => layer.type === "assets"),
      {
        id: "effects",
        name: "Effects",
        type: "effects",
        visible: true,
        effects,
      },
      ...base.layers.filter((layer) => layer.type === "fog"),
    ],
  });
}

function withoutEffects(scene: SceneDocument) {
  return freezeSceneDocument({ ...scene, layers: scene.layers.filter((layer) => layer.type !== "effects") });
}

function updateShift(scene: ReturnType<typeof shiftScene>, update: Partial<RgbShiftEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "rgb-shift" ? { ...effect, ...update } : effect),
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

test("rgb shift deterministically separates channels inside its polygon and stays inside bounds", { timeout: 60_000 }, async () => {
  const scene = shiftScene();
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
  let chromaticEdges = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const difference = channelDelta(first.pixels, baseline.pixels, offset);
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (contained) {
      if (difference > 2) insideChanged++;
      const redShift = Math.abs((first.pixels[offset]! - baseline.pixels[offset]!) - (first.pixels[offset + 1]! - baseline.pixels[offset + 1]!));
      const blueShift = Math.abs((first.pixels[offset + 2]! - baseline.pixels[offset + 2]!) - (first.pixels[offset + 1]! - baseline.pixels[offset + 1]!));
      if (redShift + blueShift > 6) chromaticEdges++;
    } else if (difference > 1) {
      outsideChanged++;
    }
  }
  assert.ok(insideChanged > 800, `${insideChanged} pixels inside the polygon should show channel separation`);
  assert.ok(chromaticEdges > 500, `${chromaticEdges} pixels should show red/blue channel separation around edges`);
  assert.equal(outsideChanged, 0);
});

test("rgb shift supports authored prism tint and intensity, speed, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const white = shiftScene();
  const tinted = shiftScene({ r: 255, g: 170, b: 220 });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const whitePixels = await renderHeadlessScene({ ...options, scene: white });
  const tintedPixels = await renderHeadlessScene({ ...options, scene: tinted });
  assert.notEqual(digest(whitePixels.pixels), digest(tintedPixels.pixels));

  const base = shiftScene();
  const calm = await renderHeadlessScene({ ...options, scene: updateShift(base, { intensity: 0.1 }) });
  const strong = await renderHeadlessScene({ ...options, scene: updateShift(base, { intensity: 1 }) });
  assert.notEqual(digest(calm.pixels), digest(strong.pixels));
  const slow = await renderHeadlessScene({ ...options, scene: updateShift(base, { speed: 0.1 }) });
  const fast = await renderHeadlessScene({ ...options, scene: updateShift(base, { speed: 1.1 }) });
  assert.notEqual(digest(slow.pixels), digest(fast.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateShift(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateShift(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const smooth = await renderHeadlessScene({ ...options, scene: updateShift(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateShift(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(smooth.pixels), digest(wild.pixels));
});

test("rgb shift composes after an earlier background effect and affects later layer order", { timeout: 60_000 }, async () => {
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const single = await renderHeadlessScene({ ...options, scene: shiftScene() });
  const combined = await renderHeadlessScene({ ...options, scene: shiftScene(RGB_SHIFT.color, {}, ["heat-shimmer"]) });
  assert.notEqual(digest(single.pixels), digest(combined.pixels));

  const base = createSampleSceneDocument();
  const makeOrder = (effects: readonly (RgbShiftEffect | HeatShimmerEffect)[]) => freezeSceneDocument({
    ...base,
    layers: [
      ...base.layers.filter((layer) => layer.type === "assets"),
      { id: "effects", name: "Effects", type: "effects", visible: true, effects },
      ...base.layers.filter((layer) => layer.type === "fog"),
    ],
  });
  const shiftThenHeat = await renderHeadlessScene({ ...options, scene: makeOrder([RGB_SHIFT, HEAT_SHIMMER]) });
  const heatThenShift = await renderHeadlessScene({ ...options, scene: makeOrder([HEAT_SHIMMER, RGB_SHIFT]) });
  assert.notEqual(digest(shiftThenHeat.pixels), digest(heatThenShift.pixels));
});


test("rgb shift samples effects rendered in lower layers", { timeout: 60_000 }, async () => {
  const lava: LavaPoolEffect = {
    id: "lava",
    kind: "lava-pool",
    name: "Lava Pool",
    visible: true,
    vertices: [{ x: 8, y: 7 }, { x: 24, y: 6 }, { x: 26, y: 15 }, { x: 10, y: 16 }],
    seed: 1234,
    color: { r: 255, g: 94, b: 24 },
    opacity: 0.95,
    crust: 0.58,
    speed: 0.22,
    scale: 2.6,
    turbulence: 0.65,
    minTemperature: 400,
    maxTemperature: 6000,
  };
  const base = createSampleSceneDocument();
  const assets = base.layers.filter((layer) => layer.type === "assets");
  const makeScene = (layers: readonly SceneDocument["layers"][number][]) => freezeSceneDocument({
    ...base,
    layers: [...assets, ...layers],
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const lowerOnly = await renderHeadlessScene({
    ...options,
    scene: makeScene([{ id: "low", name: "Low", type: "effects", visible: true, effects: [lava] }]),
  });
  const withShift = await renderHeadlessScene({
    ...options,
    scene: makeScene([
      { id: "low", name: "Low", type: "effects", visible: true, effects: [lava] },
      { id: "high", name: "High", type: "effects", visible: true, effects: [RGB_SHIFT] },
    ]),
  });
  let lavaPixels = 0;
  let shiftedLavaPixels = 0;
  for (let offset = 0; offset < lowerOnly.pixels.length; offset += 4) {
    const r = lowerOnly.pixels[offset]!;
    const g = lowerOnly.pixels[offset + 1]!;
    const b = lowerOnly.pixels[offset + 2]!;
    if (r < 120 || r - b < 55 || r - g < 20) continue;
    lavaPixels++;
    if (channelDelta(withShift.pixels, lowerOnly.pixels, offset) > 8) shiftedLavaPixels++;
  }
  assert.ok(lavaPixels > 300, `${lavaPixels} baseline lava pixels should be present`);
  assert.ok(shiftedLavaPixels > 120, `${shiftedLavaPixels} lower-layer lava pixels should be shifted by RGB Shift`);
});

test("rgb shift updates live parameters and fades resources in and out", { timeout: 60_000 }, async () => {
  const complete = shiftScene();
  const effectLayer = complete.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const effect = effectLayer.effects[0]!;
  const initial = freezeSceneDocument({
    ...complete,
    layers: complete.layers.map((layer) => layer.id === effectLayer.id ? { ...effectLayer, effects: [] } : layer),
  });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "rgb-shift-lifecycle" });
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

    const changed = { ...effect, color: { r: 255, g: 170, b: 220 }, intensity: 0.35, scale: 4.5, speed: 0.65, turbulence: 0.3 };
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
