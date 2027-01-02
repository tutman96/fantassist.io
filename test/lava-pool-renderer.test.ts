import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { LavaPoolEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("lava pool shader uses blackbody temperature, curl-noise, and shared noise helpers", async () => {
  const shader = (await loadSceneShaders()).lavaPool.wgsl;
  assert.match(shader, /lava_blackbody_color/);
  assert.match(shader, /blackbodyChroma/);
  assert.match(shader, /blackbodyLuminance/);
  assert.match(shader, /params\.color/);
  assert.match(shader, /params\.min_temperature/);
  assert.match(shader, /params\.max_temperature/);
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /lava_plate_edge/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function lavaScene(color = { r: 255, g: 94, b: 24 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "lava-pool",
        kind: "lava-pool",
        name: "Lava Pool",
        visible: true,
        vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
        seed: 7361,
        color,
        opacity: 0.95,
        crust: 0.58,
        speed: 0.22,
        scale: 2.6,
        turbulence: 0.65,
        minTemperature: 400,
        maxTemperature: 6000,
      }],
    }],
    assets: [],
  });
}

function updateLava(scene: ReturnType<typeof lavaScene>, update: Partial<LavaPoolEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "lava-pool" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("lava pools animate deterministically inside their polygon with molten and dark crust pixels", { timeout: 60_000 }, async () => {
  const scene = lavaScene();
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
  let molten = 0;
  let crust = 0;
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
    if (red > 120 && red > blue + 20) molten++;
    if (value > 3 && value < 60) crust++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain lava`);
  assert.equal(outside, 0);
  assert.ok(molten > 300, `${molten} pixels should show glowing molten seams`);
  assert.ok(crust > 300, `${crust} pixels should show dark cooling crust`);
  const edgeX = Math.floor((7.5 - bounds.left) / bounds.width * size[0]);
  const edgeY = Math.floor((10.5 - bounds.top) / bounds.height * size[1]);
  const edgeOffset = (edgeY * size[0] + edgeX) * 4;
  assert.ok(
    Math.max(first.pixels[edgeOffset], first.pixels[edgeOffset + 1], first.pixels[edgeOffset + 2]) > 3,
    "lava should fill to the polygon boundary instead of leaving an inset border"
  );
});

test("lava pool stays fixed in scene space while its melt churns in place", { timeout: 60_000 }, async () => {
  const scene = lavaScene();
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
      const weight = pixels[pixel * 4]!;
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 2.5, `lava pool centroid should not drift: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 3 && Math.abs(firstStats.maxX - laterStats.maxX) <= 3, "lava pool horizontal bounds should remain fixed");
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 3 && Math.abs(firstStats.maxY - laterStats.maxY) <= 3, "lava pool vertical bounds should remain fixed");
});

test("lava pool supports authored color variants and crust amount changes", { timeout: 60_000 }, async () => {
  const base = lavaScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const orange = await renderHeadlessScene({ ...options, scene: base });
  const blue = await renderHeadlessScene({ ...options, scene: lavaScene({ r: 70, g: 130, b: 255 }) });
  assert.notEqual(digest(orange.pixels), digest(blue.pixels));
  let blueDominant = 0;
  for (let offset = 0; offset < blue.pixels.length; offset += 4) {
    if (blue.pixels[offset + 2] > blue.pixels[offset] + 8) blueDominant++;
  }
  assert.ok(blueDominant > 100, `${blueDominant} blue lava pixels should reflect the authored color`);
  const cooler = await renderHeadlessScene({ ...options, scene: updateLava(base, { maxTemperature: 2200 }) });
  const hotter = await renderHeadlessScene({ ...options, scene: updateLava(base, { maxTemperature: 9000 }) });
  assert.notEqual(digest(orange.pixels), digest(cooler.pixels));
  assert.notEqual(digest(cooler.pixels), digest(hotter.pixels));
  const thinCrust = await renderHeadlessScene({ ...options, scene: updateLava(base, { crust: 0.3 }) });
  const thickCrust = await renderHeadlessScene({ ...options, scene: updateLava(base, { crust: 0.9 }) });
  const bareMelt = await renderHeadlessScene({ ...options, scene: updateLava(base, { crust: 0 }) });
  assert.notEqual(digest(thinCrust.pixels), digest(thickCrust.pixels));
  assert.notEqual(digest(bareMelt.pixels), digest(thinCrust.pixels));
  const darkPixels = (pixels: Uint8Array) => {
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const value = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
      if (value > 3 && value < 60) count++;
    }
    return count;
  };
  assert.ok(darkPixels(bareMelt.pixels) < 150, `${darkPixels(bareMelt.pixels)} dark pixels should remain when crust is 0% (allowing antialiased shoreline pixels)`);
  assert.ok(darkPixels(thickCrust.pixels) > darkPixels(thinCrust.pixels), "more crust should increase dark cooled surface pixels");
  assert.ok(darkPixels(thinCrust.pixels) > darkPixels(bareMelt.pixels), "some crust should introduce dark cooled surface pixels");
});

test("lava pools update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = lavaScene();
  const poolLayer = complete.layers[0];
  assert.equal(poolLayer.type, "effects");
  const pool = poolLayer.effects[0];
  assert.equal(pool.kind, "lava-pool");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...poolLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "lava-pool-lifecycle" });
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

    const changed = { ...pool, color: { r: 70, g: 130, b: 255 }, crust: 0.3, scale: 3.5, speed: 0.65, turbulence: 0.3 };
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
