import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { VortexEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("vortex shader uses spiral geometry, shared noise helpers, and authored color", async () => {
  const shader = (await loadSceneShaders()).vortex.wgsl;
  assert.match(shader, /polygon_center/);
  assert.match(shader, /polygon_radius/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /procedural_gradient_noise/);
  assert.match(shader, /params\.swirl/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function vortexScene(color = { r: 111, g: 190, b: 255 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "vortex",
        kind: "vortex",
        name: "Vortex",
        visible: true,
        vertices: [{ x: 7, y: 5 }, { x: 20, y: 5 }, { x: 28, y: 11 }, { x: 24, y: 19 }, { x: 11, y: 20 }, { x: 5, y: 12 }],
        seed: 7361,
        color,
        opacity: 0.9,
        swirl: 0.65,
        speed: 0.34,
        scale: 2.4,
        turbulence: 0.64,
      }],
    }],
    assets: [],
  });
}

function updateVortex(scene: ReturnType<typeof vortexScene>, update: Partial<VortexEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "vortex" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("vortices animate deterministically inside their polygon with bright spiral arms", { timeout: 60_000 }, async () => {
  const scene = vortexScene();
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
  let brightArms = 0;
  let deepGaps = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const red = first.pixels[offset];
    const green = first.pixels[offset + 1];
    const blue = first.pixels[offset + 2];
    const value = Math.max(red, green, blue);
    if (value <= 3) continue;
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 5 && gridX <= 28 && gridY >= 5 && gridY <= 20;
    if (contained) inside++;
    else outside++;
    if (value > 110) brightArms++;
    if (value < 60) deepGaps++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain the vortex`);
  assert.equal(outside, 0);
  assert.ok(brightArms > 500, `${brightArms} pixels should show bright spiral arms`);
  assert.ok(deepGaps > 300, `${deepGaps} pixels should show dark gaps between arms`);
});

test("vortex stays anchored to its polygon while spinning in place", { timeout: 60_000 }, async () => {
  const scene = vortexScene();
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
      const weight = pixels[pixel * 4 + 2]!;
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 8, `vortex brightness centroid should stay near the polygon center: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 3 && Math.abs(firstStats.maxX - laterStats.maxX) <= 3, "vortex horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 3 && Math.abs(firstStats.maxY - laterStats.maxY) <= 3, "vortex vertical bounds should remain fixed");
});

test("vortex supports authored color and swirl, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = vortexScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const blue = await renderHeadlessScene({ ...options, scene: base });
  const purple = await renderHeadlessScene({ ...options, scene: vortexScene({ r: 190, g: 110, b: 255 }) });
  assert.notEqual(digest(blue.pixels), digest(purple.pixels));
  let redDominant = 0;
  for (let offset = 0; offset < purple.pixels.length; offset += 4) {
    if (purple.pixels[offset] > blue.pixels[offset] + 10) redDominant++;
  }
  assert.ok(redDominant > 100, `${redDominant} red/purple pixels should reflect the authored color`);
  const loose = await renderHeadlessScene({ ...options, scene: updateVortex(base, { swirl: 0.1 }) });
  const dense = await renderHeadlessScene({ ...options, scene: updateVortex(base, { swirl: 0.95 }) });
  assert.notEqual(digest(loose.pixels), digest(dense.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateVortex(base, { scale: 1.1 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateVortex(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const calm = await renderHeadlessScene({ ...options, scene: updateVortex(base, { turbulence: 0.05 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateVortex(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(calm.pixels), digest(wild.pixels));
});

test("vortices update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = vortexScene();
  const effectLayer = complete.layers[0];
  assert.equal(effectLayer.type, "effects");
  const effect = effectLayer.effects[0];
  assert.equal(effect.kind, "vortex");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...effectLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "vortex-lifecycle" });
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

    const changed = { ...effect, color: { r: 190, g: 110, b: 255 }, swirl: 0.3, scale: 3.5, speed: 0.65, turbulence: 0.3 };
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
