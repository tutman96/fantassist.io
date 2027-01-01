import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { UnderwaterCausticsEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("underwater caustics shader uses a warped cell network, hot nodes, and shared noise helpers", async () => {
  const shader = (await loadSceneShaders()).underwaterCaustics.wgsl;
  assert.match(shader, /caustic_cell/);
  assert.match(shader, /caustic_hash_cell/);
  assert.match(shader, /primary_node/);
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /params\.intensity/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /shore_/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function causticsScene(color = { r: 118, g: 214, b: 255 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "underwater-caustics",
        kind: "underwater-caustics",
        name: "Underwater Caustics",
        visible: true,
        vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
        seed: 5521,
        color,
        opacity: 0.82,
        intensity: 0.72,
        speed: 0.32,
        scale: 3.2,
        turbulence: 0.62,
      }],
    }],
    assets: [],
  });
}

function updateCaustics(scene: ReturnType<typeof causticsScene>, update: Partial<UnderwaterCausticsEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "underwater-caustics" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("underwater caustics animate deterministically inside their polygon with bright filaments", { timeout: 60_000 }, async () => {
  const scene = causticsScene();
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
  let coolWater = 0;
  let brightFilaments = 0;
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
    if (blue >= red && green >= red) coolWater++;
    if (value > 130) brightFilaments++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain caustics`);
  assert.equal(outside, 0);
  assert.ok(coolWater > 500, `${coolWater} pixels should read as cool water`);
  assert.ok(brightFilaments > 150, `${brightFilaments} pixels should show bright caustic filaments`);
});

test("underwater caustics keeps cell interiors transparent enough to overlay a map", { timeout: 60_000 }, async () => {
  const sample = causticsScene();
  const effect = sample.layers[0];
  assert.equal(effect.type, "effects");
  const map = createSampleSceneDocument();
  const mapOnly = freezeSceneDocument({ ...map, layers: map.layers });
  const overlaid = freezeSceneDocument({
    ...map,
    layers: [...map.layers, { id: "effects", name: "Effects", type: "effects", visible: true, effects: effect.effects }],
  });
  const size = [256, 144] as const;
  const options = { adapter: "auto", profile: "output", size, time: 1.6 } as const;
  const baseline = await renderHeadlessScene({ ...options, scene: mapOnly });
  const composite = await renderHeadlessScene({ ...options, scene: overlaid });
  const bounds = getTableBounds(map.table, DEFAULT_DISPLAY);
  let transparentCells = 0;
  let brightFilaments = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    if (gridX < 18 || gridX > 28 || gridY < 6 || gridY > 19) continue;
    const offset = (y * size[0] + x) * 4;
    if (Math.max(baseline.pixels[offset], baseline.pixels[offset + 1], baseline.pixels[offset + 2]) <= 15) continue;
    const difference = Math.max(
      Math.abs(composite.pixels[offset] - baseline.pixels[offset]),
      Math.abs(composite.pixels[offset + 1] - baseline.pixels[offset + 1]),
      Math.abs(composite.pixels[offset + 2] - baseline.pixels[offset + 2]),
    );
    const brightness = Math.max(composite.pixels[offset], composite.pixels[offset + 1], composite.pixels[offset + 2]);
    if (difference <= 12) transparentCells++;
    if (brightness > 140 && difference > 20) brightFilaments++;
  }
  assert.ok(transparentCells > 300, `${transparentCells} map pixels should remain visible through cell interiors`);
  assert.ok(brightFilaments > 80, `${brightFilaments} pixels should show bright caustic filaments over the map`);
});

test("underwater caustics stay fixed in scene space while the light network moves in place", { timeout: 60_000 }, async () => {
  const scene = causticsScene();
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 4, `caustics should stay rooted: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 4 && Math.abs(firstStats.maxX - laterStats.maxX) <= 4, "caustic horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 4 && Math.abs(firstStats.maxY - laterStats.maxY) <= 4, "caustic vertical bounds should remain fixed");
});

test("underwater caustics support intensity, authored color, speed, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = causticsScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const cool = await renderHeadlessScene({ ...options, scene: base });
  const warm = await renderHeadlessScene({ ...options, scene: causticsScene({ r: 255, g: 170, b: 90 }) });
  assert.notEqual(digest(cool.pixels), digest(warm.pixels));
  const warmth = (pixels: Uint8Array) => {
    let total = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      if (Math.max(red, green, blue) <= 3) continue;
      total += red - blue;
      count++;
    }
    return total / Math.max(count, 1);
  };
  assert.ok(warmth(warm.pixels) > warmth(cool.pixels) + 12, "authored color should tint the water and caustics");

  const dim = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { intensity: 0.1 }) });
  const bright = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { intensity: 1 }) });
  assert.notEqual(digest(dim.pixels), digest(bright.pixels));
  const brightness = (pixels: Uint8Array) => {
    let total = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const value = (pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3;
      if (value > 3) { total += value; count++; }
    }
    return total / Math.max(count, 1);
  };
  assert.ok(brightness(bright.pixels) > brightness(dim.pixels) + 8, "higher intensity should brighten the caustic filaments");

  const slow = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { speed: 0.1 }) });
  const fast = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { speed: 1.1 }) });
  assert.notEqual(digest(slow.pixels), digest(fast.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const calm = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(calm.pixels), digest(wild.pixels));
});

test("underwater caustics update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = causticsScene();
  const effectLayer = complete.layers[0];
  assert.equal(effectLayer.type, "effects");
  const effect = effectLayer.effects[0];
  assert.equal(effect.kind, "underwater-caustics");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...effectLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "underwater-caustics-lifecycle" });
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

    const changed = { ...effect, color: { r: 255, g: 170, b: 90 }, intensity: 0.25, scale: 4.5, speed: 0.65, turbulence: 0.3 };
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
