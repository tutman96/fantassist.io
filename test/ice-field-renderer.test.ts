import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { IceFieldEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("ice field shader uses fracture, curl-noise, and shared noise helpers", async () => {
  const shader = (await loadSceneShaders()).iceField.wgsl;
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /ice_plate/);
  assert.match(shader, /params\.color/);
  assert.match(shader, /params\.frost/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function iceScene(color = { r: 146, g: 218, b: 255 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "ice-field",
        kind: "ice-field",
        name: "Ice Field",
        visible: true,
        vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
        seed: 7361,
        color,
        opacity: 0.88,
        frost: 0.55,
        speed: 0.24,
        scale: 2.8,
        turbulence: 0.58,
      }],
    }],
    assets: [],
  });
}

function updateIce(scene: ReturnType<typeof iceScene>, update: Partial<IceFieldEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "ice-field" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("ice fields animate deterministically inside their polygon with frost and cracks", { timeout: 60_000 }, async () => {
  const scene = iceScene();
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
  let icy = 0;
  let brightCracks = 0;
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
    if (blue >= red) icy++;
    if (value > 190) brightCracks++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain ice`);
  assert.equal(outside, 0);
  assert.ok(icy > 500, `${icy} pixels should read as cool ice`);
  assert.ok(brightCracks > 300, `${brightCracks} pixels should show bright fracture ridges`);
});

test("ice field stays fixed in scene space while its shimmer moves in place", { timeout: 60_000 }, async () => {
  const scene = iceScene();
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 2.5, `ice field centroid should not move: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 3 && Math.abs(firstStats.maxX - laterStats.maxX) <= 3, "ice field horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 3 && Math.abs(firstStats.maxY - laterStats.maxY) <= 3, "ice field vertical bounds should remain fixed");
});

test("ice field supports authored color variants and frost coverage changes", { timeout: 60_000 }, async () => {
  const base = iceScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const blue = await renderHeadlessScene({ ...options, scene: base });
  const green = await renderHeadlessScene({ ...options, scene: iceScene({ r: 118, g: 222, b: 74 }) });
  assert.notEqual(digest(blue.pixels), digest(green.pixels));
  const greenBias = (pixels: Uint8Array) => {
    let total = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const red = pixels[offset];
      const greenChannel = pixels[offset + 1];
      const blueChannel = pixels[offset + 2];
      if (Math.max(red, greenChannel, blueChannel) <= 3) continue;
      total += greenChannel - (red + blueChannel) / 2;
      count++;
    }
    return total / Math.max(count, 1);
  };
  assert.ok(greenBias(green.pixels) > greenBias(blue.pixels) + 12, "authored color should tint the ice field");
  const clear = await renderHeadlessScene({ ...options, scene: updateIce(base, { frost: 0.05 }) });
  const frosted = await renderHeadlessScene({ ...options, scene: updateIce(base, { frost: 0.95 }) });
  assert.notEqual(digest(clear.pixels), digest(frosted.pixels));
  const brightness = (pixels: Uint8Array) => {
    let total = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const value = (pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3;
      if (value > 3) { total += value; count++; }
    }
    return total / Math.max(count, 1);
  };
  assert.ok(brightness(frosted.pixels) > brightness(clear.pixels) + 8, "more frost should brighten the ice field");
  const smallScale = await renderHeadlessScene({ ...options, scene: updateIce(base, { scale: 1.2 }) });
  const largeScale = await renderHeadlessScene({ ...options, scene: updateIce(base, { scale: 5.5 }) });
  assert.notEqual(digest(smallScale.pixels), digest(largeScale.pixels));
});

test("ice fields update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = iceScene();
  const poolLayer = complete.layers[0];
  assert.equal(poolLayer.type, "effects");
  const pool = poolLayer.effects[0];
  assert.equal(pool.kind, "ice-field");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...poolLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "ice-field-lifecycle" });
  const destination = target(gpu, { size: [256, 144], format: "rgba8unorm" });
  try {
    const executor = createSceneExecutor(
      gpu, destination, createRenderPlan("output"), await loadSceneShaders(),
      { kind: "output", table: initial.table, display: DEFAULT_DISPLAY }, engine.getSnapshot(),
    );
    await executor.prewarm();
    await executor.render(0);
    const baseline = await destination.color.read({ mipLevel: 0, region: "all" });
    assert.equal(engine.dispatch({ type: "effect.insert", layerId: poolLayer.id, effect: pool }).ok, true);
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

    const changed = { ...pool, color: { r: 118, g: 222, b: 74 }, frost: 0.2, scale: 3.5, speed: 0.65, turbulence: 0.3 };
    assert.equal(engine.dispatch({ type: "effect.update", layerId: poolLayer.id, effectId: pool.id, effect: changed }).ok, true);
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.24);
    assert.notEqual(digest(await destination.color.read({ mipLevel: 0, region: "all" })), digest(full));

    assert.equal(engine.dispatch({ type: "effect.update", layerId: poolLayer.id, effectId: pool.id, effect: { ...changed, visible: false } }).ok, true);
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
