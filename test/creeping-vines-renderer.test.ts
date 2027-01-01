import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { CreepingVinesEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("creeping vines shader uses vine networks, leaves, curl-noise, and shared noise helpers", async () => {
  const shader = (await loadSceneShaders()).creepingVines.wgsl;
  assert.match(shader, /vine_plate/);
  assert.match(shader, /vine_leaf/);
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /params\.growth/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function vinesScene(color = { r: 84, g: 168, b: 76 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "creeping-vines",
        kind: "creeping-vines",
        name: "Creeping Vines",
        visible: true,
        vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
        seed: 7361,
        color,
        opacity: 0.94,
        growth: 0.65,
        speed: 0.28,
        scale: 2.4,
        turbulence: 0.68,
      }],
    }],
    assets: [],
  });
}

function updateVines(scene: ReturnType<typeof vinesScene>, update: Partial<CreepingVinesEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "creeping-vines" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("creeping vines animate deterministically inside their polygon with stems, leaves, and moss", { timeout: 60_000 }, async () => {
  const scene = vinesScene();
  const size = [512, 288] as const;
  const render = (time: number) => renderHeadlessScene({ adapter: "auto", profile: "output", size, time, scene });
  const first = await render(2.2);
  const repeated = await render(2.2);
  const later = await render(3.4);
  assert.equal(digest(first.pixels), digest(repeated.pixels));
  assert.notEqual(digest(first.pixels), digest(later.pixels));

  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  let inside = 0;
  let outside = 0;
  let greenFoliage = 0;
  let darkGround = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const red = first.pixels[offset];
    const green = first.pixels[offset + 1];
    const blue = first.pixels[offset + 2];
    const value = Math.max(red, green, blue);
    if (value <= 3) continue;
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (contained) inside++;
    else outside++;
    if (green > red + 10 && green > blue + 10) greenFoliage++;
    if (value > 3 && value < 55) darkGround++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain vines`);
  assert.equal(outside, 0);
  assert.ok(greenFoliage > 500, `${greenFoliage} pixels should show green foliage`);
  assert.ok(darkGround > 300, `${darkGround} pixels should show dark moss or shadows`);
});

test("creeping vines stay rooted in scene space while leaves sway in place", { timeout: 60_000 }, async () => {
  const scene = vinesScene();
  const size = [512, 288] as const;
  const render = (time: number) => renderHeadlessScene({ adapter: "auto", profile: "output", size, time, scene });
  const first = await render(1.6);
  const later = await render(3.6);
  const stats = (pixels: Uint8Array) => {
    let total = 0;
    let sumX = 0;
    let sumY = 0;
    let minX: number = size[0];
    let maxX = -1;
    let minY: number = size[1];
    let maxY = -1;
    for (let pixel = 0; pixel < size[0] * size[1]; pixel++) {
      const weight = pixels[pixel * 4 + 1]!;
      if (weight <= 12) continue;
      const x = pixel % size[0];
      const y = Math.floor(pixel / size[0]);
      total += weight;
      sumX += x * weight;
      sumY += y * weight;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { centerX: sumX / total, centerY: sumY / total, minX, maxX, minY, maxY };
  };
  const firstStats = stats(first.pixels);
  const laterStats = stats(later.pixels);
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 5, `vines should stay rooted: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 8 && Math.abs(firstStats.maxX - laterStats.maxX) <= 8, "vine horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 8 && Math.abs(firstStats.maxY - laterStats.maxY) <= 8, "vine vertical bounds should remain fixed");
});

test("creeping vines support growth, authored color, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = vinesScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const green = await renderHeadlessScene({ ...options, scene: base });
  const autumn = await renderHeadlessScene({ ...options, scene: vinesScene({ r: 220, g: 132, b: 58 }) });
  assert.notEqual(digest(green.pixels), digest(autumn.pixels));
  let autumnDominant = 0;
  for (let offset = 0; offset < autumn.pixels.length; offset += 4) {
    if (autumn.pixels[offset] > autumn.pixels[offset + 1] + 8) autumnDominant++;
  }
  assert.ok(autumnDominant > 100, `${autumnDominant} autumn pixels should reflect the authored color`);
  const sparse = await renderHeadlessScene({ ...options, scene: updateVines(base, { growth: 0.08 }) });
  const lush = await renderHeadlessScene({ ...options, scene: updateVines(base, { growth: 0.98 }) });
  assert.notEqual(digest(sparse.pixels), digest(lush.pixels));
  const visible = (pixels: Uint8Array) => {
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) > 3) count++;
    }
    return count;
  };
  assert.ok(visible(lush.pixels) > visible(sparse.pixels) * 1.5, "more growth should cover more of the polygon");
  const small = await renderHeadlessScene({ ...options, scene: updateVines(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateVines(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const calm = await renderHeadlessScene({ ...options, scene: updateVines(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateVines(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(calm.pixels), digest(wild.pixels));
});

test("creeping vines update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = vinesScene();
  const effectLayer = complete.layers[0];
  assert.equal(effectLayer.type, "effects");
  const effect = effectLayer.effects[0];
  assert.equal(effect.kind, "creeping-vines");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...effectLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "creeping-vines-lifecycle" });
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

    const changed = { ...effect, color: { r: 220, g: 132, b: 58 }, growth: 0.3, scale: 3.5, speed: 0.65, turbulence: 0.3 };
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
