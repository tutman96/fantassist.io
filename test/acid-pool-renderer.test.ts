import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { AcidPoolEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("acid pool shader uses the shared procedural noise helpers", async () => {
  const shader = (await loadSceneShaders()).acidPool.wgsl;
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /procedural_gradient_noise/);
  assert.match(shader, /acid_bubble/);
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /pop_ring/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function acidScene(color = { r: 118, g: 222, b: 74 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "acid-pool",
        kind: "acid-pool",
        name: "Acid Pool",
        visible: true,
        vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
        seed: 7361,
        color,
        opacity: 0.86,
        bubbles: 0.6,
        speed: 0.34,
        scale: 2.4,
        turbulence: 0.72,
      }],
    }],
    assets: [],
  });
}

function updateAcid(scene: ReturnType<typeof acidScene>, update: Partial<AcidPoolEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "acid-pool" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("acid pools animate deterministically in top-down grid space and stay inside their polygon", { timeout: 60_000 }, async () => {
  const scene = acidScene();
  const size = [512, 288] as const;
  const render = (time: number) => renderHeadlessScene({ adapter: "auto", profile: "output", size, time, scene });
  const first = await render(2.5);
  const repeated = await render(2.5);
  const later = await render(5);
  assert.equal(digest(first.pixels), digest(repeated.pixels));
  assert.notEqual(digest(first.pixels), digest(later.pixels));

  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  let inside = 0;
  let outside = 0;
  let greenDominant = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const red = first.pixels[offset];
    const green = first.pixels[offset + 1];
    const blue = first.pixels[offset + 2];
    const value = Math.max(red, green, blue);
    if (value <= 3) continue;
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const insideBuilder = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (insideBuilder) inside++;
    if (!insideBuilder) outside++;
    if (green > red + 8 && green > blue + 8) greenDominant++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain acid surface`);
  assert.equal(outside, 0);
  assert.ok(greenDominant > inside * 0.8, `${greenDominant}/${inside} acid pixels should retain the green authored palette`);
});

test("acid pool stays fixed in scene space while its surface animates", { timeout: 60_000 }, async () => {
  const scene = acidScene();
  const size = [512, 288] as const;
  const render = (time: number) => renderHeadlessScene({ adapter: "auto", profile: "output", size, time, scene });
  const first = await render(1.6);
  const later = await render(3.6);
  assert.notEqual(digest(first.pixels), digest(later.pixels));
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 1.5, `acid pool centroid should not drift: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 2 && Math.abs(firstStats.maxX - laterStats.maxX) <= 2, "acid pool horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 2 && Math.abs(firstStats.maxY - laterStats.maxY) <= 2, "acid pool vertical bounds should remain fixed");
});

test("acid pool supports distinct color variants and bubble amount", { timeout: 60_000 }, async () => {
  const base = acidScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 1.6 } as const;
  const green = await renderHeadlessScene({ ...options, scene: base });
  const violet = await renderHeadlessScene({ ...options, scene: acidScene({ r: 148, g: 74, b: 222 }) });
  assert.notEqual(digest(green.pixels), digest(violet.pixels));
  let violetDominant = 0;
  for (let offset = 0; offset < violet.pixels.length; offset += 4) {
    if (violet.pixels[offset] > violet.pixels[offset + 1] + 8 && violet.pixels[offset + 2] > violet.pixels[offset + 1] + 8) violetDominant++;
  }
  assert.ok(violetDominant > 100, `${violetDominant} violet acid pixels should reflect the authored color`);

  const noBubbles = await renderHeadlessScene({ ...options, scene: updateAcid(base, { bubbles: 0 }) });
  const lotsOfBubbles = await renderHeadlessScene({ ...options, scene: updateAcid(base, { bubbles: 1 }) });
  const defaultBubbles = await renderHeadlessScene({ ...options, scene: base });
  assert.equal(noBubbles.pixels.some((value, index) => index % 4 !== 3 && value > 3), true);
  assert.notEqual(digest(defaultBubbles.pixels), digest(noBubbles.pixels));
  assert.notEqual(digest(defaultBubbles.pixels), digest(lotsOfBubbles.pixels));
  const lower = await renderHeadlessScene({ ...options, scene: updateAcid(base, { seed: 16_777_216 }) });
  const upper = await renderHeadlessScene({ ...options, scene: updateAcid(base, { seed: 16_777_217 }) });
  assert.notEqual(digest(lower.pixels), digest(upper.pixels));
});

test("acid pools update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = acidScene();
  const poolLayer = complete.layers[0];
  assert.equal(poolLayer.type, "effects");
  const pool = poolLayer.effects[0];
  assert.equal(pool.kind, "acid-pool");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...poolLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "acid-pool-lifecycle" });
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

    const changed = { ...pool, color: { r: 148, g: 74, b: 222 }, bubbles: 0.3, scale: 3.5, speed: 0.65, turbulence: 0.3 };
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
