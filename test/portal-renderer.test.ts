import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { PortalEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("portal shader uses circular point params, shared noise helpers, and authored color", async () => {
  const shader = (await loadSceneShaders()).portal.wgsl;
  assert.match(shader, /params\.center/);
  assert.match(shader, /params\.radius/);
  assert.match(shader, /params\.swirl/);
  assert.match(shader, /params\.rim/);
  assert.match(shader, /params\.color/);
  assert.match(shader, /procedural_fbm3/);
  assert.match(shader, /procedural_hash_u32/);
  assert.match(shader, /swirl_aa/);
  assert.match(shader, /wave_a_aa/);
  assert.match(shader, /radial_pixel/);
  assert.match(shader, /outer_arc_width/);
  assert.match(shader, /fwidth\(/);
  assert.doesNotMatch(shader, /\bdrift\b/);
});

function portalScene(color = { r: 112, g: 62, b: 255 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "portal",
        kind: "portal",
        name: "Portal",
        visible: true,
        position: { x: 15, y: 12 },
        radius: 4.5,
        seed: 7361,
        color,
        opacity: 0.92,
        swirl: 0.7,
        rim: 0.55,
        speed: 0.35,
        turbulence: 0.6,
      }],
    }],
    assets: [],
  });
}

function updatePortal(scene: ReturnType<typeof portalScene>, update: Partial<PortalEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "portal" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("portals animate deterministically inside their circular extent with rim and interior pixels", { timeout: 60_000 }, async () => {
  const scene = portalScene();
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
  let brightRim = 0;
  let interior = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const red = first.pixels[offset];
    const green = first.pixels[offset + 1];
    const blue = first.pixels[offset + 2];
    const value = Math.max(red, green, blue);
    if (value <= 3) continue;
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const distance = Math.hypot(gridX - 15, gridY - 12);
    if (distance <= 4.5 * 1.17) inside++;
    else outside++;
    if (value > 150) brightRim++;
    if (distance < 3.2 && red + blue > 40) interior++;
  }
  assert.ok(inside > 1_000, `${inside} pixels should contain the portal`);
  assert.equal(outside, 0);
  assert.ok(brightRim > 300, `${brightRim} pixels should show the bright rim`);
  assert.ok(interior > 400, `${interior} pixels should show the cosmic interior`);
});

test("portal stays anchored while its interior spins in place", { timeout: 60_000 }, async () => {
  const scene = portalScene();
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
  assert.ok(Math.hypot(firstStats.centerX - laterStats.centerX, firstStats.centerY - laterStats.centerY) < 2.5, `portal centroid should stay anchored: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minX - laterStats.minX) <= 8 && Math.abs(firstStats.maxX - laterStats.maxX) <= 8, `portal horizontal bounds should remain fixed: ${JSON.stringify({ firstStats, laterStats })}`);
  assert.ok(Math.abs(firstStats.minY - laterStats.minY) <= 8 && Math.abs(firstStats.maxY - laterStats.maxY) <= 8, `portal vertical bounds should remain fixed: ${JSON.stringify({ firstStats, laterStats })}`);
});

test("portal supports authored color, radius, swirl, rim, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = portalScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const violet = await renderHeadlessScene({ ...options, scene: base });
  const teal = await renderHeadlessScene({ ...options, scene: portalScene({ r: 90, g: 220, b: 220 }) });
  assert.notEqual(digest(violet.pixels), digest(teal.pixels));
  let greenDominant = 0;
  for (let offset = 0; offset < teal.pixels.length; offset += 4) {
    if (teal.pixels[offset + 1] > teal.pixels[offset] + 10) greenDominant++;
  }
  assert.ok(greenDominant > 100, `${greenDominant} green/teal portal pixels should reflect the authored color`);
  const small = await renderHeadlessScene({ ...options, scene: updatePortal(base, { radius: 2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updatePortal(base, { radius: 4.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const visible = (pixels: Uint8Array) => {
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) > 3) count++;
    }
    return count;
  };
  assert.ok(visible(large.pixels) > visible(small.pixels) * 2, "larger radius should cover more pixels");
  const calm = await renderHeadlessScene({ ...options, scene: updatePortal(base, { swirl: 0.05, rim: 0.1 }) });
  const ornate = await renderHeadlessScene({ ...options, scene: updatePortal(base, { swirl: 0.95, rim: 0.95 }) });
  assert.notEqual(digest(calm.pixels), digest(ornate.pixels));
  const still = await renderHeadlessScene({ ...options, scene: updatePortal(base, { turbulence: 0.05 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updatePortal(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(still.pixels), digest(wild.pixels));
});

test("portals update live parameters and fade resources in and out", { timeout: 60_000 }, async () => {
  const complete = portalScene();
  const effectLayer = complete.layers[0];
  assert.equal(effectLayer.type, "effects");
  const effect = effectLayer.effects[0];
  assert.equal(effect.kind, "portal");
  const initial = freezeSceneDocument({ ...complete, layers: [{ ...effectLayer, effects: [] }] });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "portal-lifecycle" });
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

    const changed = { ...effect, color: { r: 90, g: 220, b: 220 }, radius: 3, swirl: 0.3, rim: 0.9, speed: 0.65, turbulence: 0.3 };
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
