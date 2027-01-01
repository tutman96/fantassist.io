import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { SceneDocument, UnderwaterCausticsEffect } from "../src/engine/scene-document";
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

const CAUSTICS: UnderwaterCausticsEffect = {
  id: "underwater-caustics",
  kind: "underwater-caustics",
  name: "Underwater Caustics",
  visible: true,
  vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
  seed: 5521,
  color: { r: 118, g: 214, b: 255 },
  opacity: 0.82,
  intensity: 0.72,
  speed: 0.32,
  scale: 3.2,
  turbulence: 0.62,
};

function causticsScene(color = CAUSTICS.color, update: Partial<UnderwaterCausticsEffect> = {}) {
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
        effects: [{ ...CAUSTICS, color, ...update }],
      },
    ],
  });
}

function withoutEffects(scene: SceneDocument) {
  return freezeSceneDocument({ ...scene, layers: scene.layers.filter((layer) => layer.type !== "effects") });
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

function channelDelta(pixels: Uint8Array, baseline: Uint8Array, offset: number) {
  return Math.max(
    Math.abs(pixels[offset]! - baseline[offset]!),
    Math.abs(pixels[offset + 1]! - baseline[offset + 1]!),
    Math.abs(pixels[offset + 2]! - baseline[offset + 2]!),
  );
}

function addedLuminance(pixels: Uint8Array, baseline: Uint8Array) {
  let total = 0;
  let count = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const over = (pixels[offset]! + pixels[offset + 1]! + pixels[offset + 2]!) / 3;
    const under = (baseline[offset]! + baseline[offset + 1]! + baseline[offset + 2]!) / 3;
    const difference = over - under;
    if (Math.abs(difference) <= 2) continue;
    total += difference;
    count++;
  }
  return count === 0 ? 0 : total / count;
}

test("underwater caustics animate deterministically inside their polygon as light on the map", { timeout: 60_000 }, async () => {
  const scene = causticsScene();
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
  let inside = 0;
  let outside = 0;
  let coolLight = 0;
  let brightFilaments = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const difference = channelDelta(first.pixels, baseline.pixels, offset);
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (contained) {
      if (difference > 3) {
        inside++;
        if (first.pixels[offset + 2]! >= first.pixels[offset]!) coolLight++;
        if (difference > 30) brightFilaments++;
      }
    } else if (difference > 1) {
      outside++;
    }
  }
  assert.ok(inside > 1_000, `${inside} pixels should receive caustic light`);
  assert.equal(outside, 0);
  assert.ok(coolLight > 500, `${coolLight} lit pixels should read as cool water light`);
  assert.ok(brightFilaments > 100, `${brightFilaments} pixels should show bright caustic filaments`);
});

test("underwater caustics multiplies with the map instead of covering it", { timeout: 60_000 }, async () => {
  const sample = causticsScene();
  const effectLayer = sample.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const map = createSampleSceneDocument();
  const mapOnly = freezeSceneDocument({ ...map, layers: map.layers });
  const overlaid = freezeSceneDocument({
    ...map,
    layers: [...map.layers, { id: "effects", name: "Effects", type: "effects", visible: true, effects: effectLayer.effects }],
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
    if (Math.max(baseline.pixels[offset]!, baseline.pixels[offset + 1]!, baseline.pixels[offset + 2]!) <= 15) continue;
    const difference = channelDelta(composite.pixels, baseline.pixels, offset);
    if (difference <= 12) transparentCells++;
    if (difference > 25) brightFilaments++;
  }
  assert.ok(transparentCells > 300, `${transparentCells} map pixels should remain unchanged through cell interiors`);
  assert.ok(brightFilaments > 40, `${brightFilaments} pixels should show caustic light over the map`);
});

test("underwater caustics stay fixed in scene space while the light network moves in place", { timeout: 60_000 }, async () => {
  const scene = causticsScene();
  const baselineScene = withoutEffects(scene);
  const size = [512, 288] as const;
  const render = (sceneToRender: SceneDocument, time: number) => renderHeadlessScene({
    adapter: "auto", profile: "output", size, time, scene: sceneToRender,
  });
  const baseline = await render(baselineScene, 1.6);
  const first = await render(scene, 1.6);
  const later = await render(scene, 3.6);
  const stats = (pixels: Uint8Array) => {
    let total = 0;
    let sumX = 0;
    let sumY = 0;
    let minX: number = size[0];
    let maxX = -1;
    let minY: number = size[1];
    let maxY = -1;
    for (let pixel = 0; pixel < size[0] * size[1]; pixel++) {
      const offset = pixel * 4;
      const weight = Math.max(0, pixels[offset + 2]! - baseline.pixels[offset + 2]!);
      if (weight <= 3) continue;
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
  const baseline = await renderHeadlessScene({
    adapter: "auto", profile: "output", size: [256, 144], time: 2.2, scene: withoutEffects(base),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const cool = await renderHeadlessScene({ ...options, scene: base });
  const warm = await renderHeadlessScene({ ...options, scene: causticsScene({ r: 255, g: 170, b: 90 }) });
  assert.notEqual(digest(cool.pixels), digest(warm.pixels));
  const addedWarmth = (pixels: Uint8Array) => {
    let total = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const deltaRed = pixels[offset]! - baseline.pixels[offset]!;
      const deltaBlue = pixels[offset + 2]! - baseline.pixels[offset + 2]!;
      if (Math.abs(deltaRed) + Math.abs(deltaBlue) <= 4) continue;
      total += deltaRed - deltaBlue;
      count++;
    }
    return total / Math.max(count, 1);
  };
  assert.ok(addedWarmth(warm.pixels) > addedWarmth(cool.pixels) + 8, "authored color should tint the caustic light");

  const dim = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { intensity: 0.1 }) });
  const bright = await renderHeadlessScene({ ...options, scene: updateCaustics(base, { intensity: 1 }) });
  assert.notEqual(digest(dim.pixels), digest(bright.pixels));
  assert.ok(addedLuminance(bright.pixels, baseline.pixels) > addedLuminance(dim.pixels, baseline.pixels) + 1, "higher intensity should brighten the caustic filaments");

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
  const effectLayer = complete.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const effect = effectLayer.effects[0]!;
  assert.equal(effect.kind, "underwater-caustics");
  const initial = freezeSceneDocument({
    ...complete,
    layers: complete.layers.map((layer) => layer.id === effectLayer.id ? { ...effectLayer, effects: [] } : layer),
  });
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
