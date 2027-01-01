import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { FirefliesEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("fireflies shader uses shared curl-noise and effect perspective helpers", async () => {
  const shader = (await loadSceneShaders()).fireflies.wgsl;
  assert.match(shader, /procedural_curl2/);
  assert.match(shader, /effect_perspective_project/);
  assert.match(shader, /effect_perspective_scale/);
});

function firefliesScene(color = { r: 224, g: 255, b: 122 }) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [{
      id: "effects",
      name: "Effects",
      type: "effects",
      visible: true,
      effects: [{
        id: "fireflies",
        kind: "fireflies",
        name: "Fireflies",
        visible: true,
        vertices: [{ x: 8, y: 8 }, { x: 32, y: 8 }, { x: 32, y: 20 }, { x: 8, y: 20 }],
        seed: 5281,
        color,
        opacity: 0.9,
        density: 1.2,
        speed: 0.9,
        particleSize: 0.12,
      }],
    }],
    assets: [],
  });
}

function updateFireflies(scene: ReturnType<typeof firefliesScene>, update: Partial<FirefliesEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "fireflies" ? { ...effect, ...update } : effect),
    } : layer),
  });
}

test("fireflies animate deterministically inside their polygon with a glowing palette", { timeout: 60_000 }, async () => {
  const scene = firefliesScene();
  const size = [512, 288] as const;
  const render = (time: number) => renderHeadlessScene({ adapter: "auto", profile: "output", size, time, scene });
  const first = await render(2.2);
  const repeated = await render(2.2);
  const later = await render(3.2);
  assert.equal(digest(first.pixels), digest(repeated.pixels));
  assert.notEqual(digest(first.pixels), digest(later.pixels));

  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  let inside = 0;
  let outside = 0;
  let glowing = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const red = first.pixels[offset];
    const green = first.pixels[offset + 1];
    const blue = first.pixels[offset + 2];
    if (Math.max(red, green, blue) <= 3) continue;
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 8 && gridX <= 32 && gridY >= 8 && gridY <= 20;
    if (contained) inside++;
    else outside++;
    if (red > blue + 8 && green > blue + 8) glowing++;
  }
  assert.ok(inside > 100, `${inside} pixels should contain fireflies`);
  assert.equal(outside, 0);
  assert.ok(glowing > inside * 0.8, `${glowing}/${inside} firefly pixels should retain the authored warm-green glow`);
});

test("fireflies support distinct color variants and particle size changes", { timeout: 60_000 }, async () => {
  const base = firefliesScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const normal = await renderHeadlessScene({ ...options, scene: base });
  const blue = await renderHeadlessScene({ ...options, scene: firefliesScene({ r: 120, g: 170, b: 255 }) });
  assert.notEqual(digest(normal.pixels), digest(blue.pixels));
  let blueDominant = 0;
  for (let offset = 0; offset < blue.pixels.length; offset += 4) {
    if (blue.pixels[offset + 2] > blue.pixels[offset] + 8 && blue.pixels[offset + 2] > blue.pixels[offset + 1] + 8) blueDominant++;
  }
  assert.ok(blueDominant > 100, `${blueDominant} blue firefly pixels should reflect the authored color`);
  const larger = await renderHeadlessScene({ ...options, scene: updateFireflies(base, { particleSize: 0.3 }) });
  assert.notEqual(digest(normal.pixels), digest(larger.pixels));
});

test("fireflies update live uniforms, reactivate while draining, and retire without context storage", { timeout: 60_000 }, async () => {
  const scene = updateFireflies(firefliesScene(), { speed: 2 });
  const engine = createSceneEngine(scene);
  const gpu = await init({ adapter: "auto", label: "fireflies-lifecycle" });
  const destination = target(gpu, { size: [256, 144], format: "rgba8unorm" });
  try {
    const executor = createSceneExecutor(
      gpu, destination, createRenderPlan("output"), await loadSceneShaders(),
      { kind: "output", table: scene.table, display: DEFAULT_DISPLAY }, engine.getSnapshot(),
    );
    await executor.prewarm();
    await executor.render(0);
    const initial = await destination.color.read({ mipLevel: 0, region: "all" });
    const layer = engine.getSnapshot().scene.layers[0];
    assert.equal(layer.type, "effects");
    const fireflies = layer.effects[0];
    assert.equal(fireflies.kind, "fireflies");

    const restyled = { ...fireflies, color: { r: 120, g: 170, b: 255 }, opacity: 0.5, particleSize: 0.2 };
    assert.equal(engine.dispatch({ type: "effect.update", layerId: layer.id, effectId: fireflies.id, effect: restyled }).ok, true);
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0);
    assert.notEqual(digest(await destination.color.read({ mipLevel: 0, region: "all" })), digest(initial), "live-only uniforms should update without replacing resources");

    const hidden = { ...restyled, visible: false };
    assert.equal(engine.dispatch({ type: "effect.update", layerId: layer.id, effectId: fireflies.id, effect: hidden }).ok, true);
    await executor.replaceEffects(engine.getSnapshot());
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.3);
    const draining = (await executor.effectEmissionDiagnostics())[0];
    assert.equal(draining.targetRate, 0);
    assert.ok(draining.liveParticles > 0);
    assert.equal(executor.effectResourceCount, 1);

    assert.equal(engine.dispatch({ type: "effect.update", layerId: layer.id, effectId: fireflies.id, effect: restyled }).ok, true);
    await executor.replaceEffects(engine.getSnapshot());
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.6);
    assert.equal(executor.effectResourceCount, 1);
    assert.ok((await executor.effectEmissionDiagnostics())[0].targetRate > 0);

    assert.equal(engine.dispatch({ type: "effect.update", layerId: layer.id, effectId: fireflies.id, effect: hidden }).ok, true);
    await executor.replaceEffects(engine.getSnapshot());
    executor.setSnapshot(engine.getSnapshot());
    await executor.render(0.9);
    await executor.render(1.2);
    await executor.render(6);
    assert.equal(executor.effectResourceCount, 0);
    assert.equal(executor.hasAnimationDemand(), false);
  } finally {
    engine.dispose();
    gpu.dispose();
  }
});
