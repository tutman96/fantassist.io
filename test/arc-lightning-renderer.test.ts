import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { ArcLightningEffect, SceneDocument } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("arc lightning shader renders jagged bolts along an open path with restrike ticks", async () => {
  const shader = (await loadSceneShaders()).arcLightning.wgsl;
  assert.match(shader, /arc_hash/);
  assert.match(shader, /main_node_lateral/);
  assert.match(shader, /main_bolt/);
  assert.match(shader, /fork_bolt/);
  assert.match(shader, /jagged_segment_distance/);
  assert.match(shader, /path_distance/);
  assert.match(shader, /bolt_tick/);
  assert.match(shader, /strike_decay/);
  assert.match(shader, /phase \* 40\.0/);
  assert.match(shader, /params\.width/);
  assert.match(shader, /params\.intensity/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /polygon_edge_distance|textureSampleLevel/);
});

const ARC_LIGHTNING: ArcLightningEffect = {
  id: "arc-lightning",
  kind: "arc-lightning",
  name: "Arc Lightning",
  visible: true,
  vertices: [{ x: 6, y: 15 }, { x: 14, y: 8 }, { x: 22, y: 13 }, { x: 33, y: 7 }],
  seed: 5521,
  color: { r: 160, g: 220, b: 255 },
  opacity: 0.95,
  width: 2.2,
  intensity: 0.88,
  speed: 0.85,
  scale: 3.2,
  turbulence: 0.68,
};

function lightningScene(color = ARC_LIGHTNING.color, update: Partial<ArcLightningEffect> = {}) {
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
        effects: [{ ...ARC_LIGHTNING, color, ...update }],
      },
      ...base.layers.filter((layer) => layer.type === "fog"),
    ],
  });
}

function withoutEffects(scene: SceneDocument) {
  return freezeSceneDocument({ ...scene, layers: scene.layers.filter((layer) => layer.type !== "effects") });
}

function updateLightning(scene: ReturnType<typeof lightningScene>, update: Partial<ArcLightningEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "arc-lightning" ? { ...effect, ...update } : effect),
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

test("arc lightning deterministically restrikes along its path and adds light over the scene", { timeout: 60_000 }, async () => {
  const scene = lightningScene();
  const baselineScene = withoutEffects(scene);
  const size = [512, 288] as const;
  const render = (sceneToRender: SceneDocument, time: number) => renderHeadlessScene({
    adapter: "auto", profile: "output", size, time, scene: sceneToRender,
  });
  const baseline = await render(baselineScene, 2.2);
  const first = await render(scene, 2.2);
  const repeated = await render(scene, 2.2);
  const nextFrame = await render(scene, 2.2 + 1 / 60);
  const later = await render(scene, 2.28);
  assert.equal(digest(first.pixels), digest(repeated.pixels));
  assert.notEqual(digest(first.pixels), digest(nextFrame.pixels));
  assert.notEqual(digest(first.pixels), digest(later.pixels));
  assert.notEqual(digest(first.pixels), digest(baseline.pixels));

  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  let insideBright = 0;
  let insideChanged = 0;
  let outsideChanged = 0;
  let coolArcPixels = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const difference = channelDelta(first.pixels, baseline.pixels, offset);
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 4 && gridX <= 35 && gridY >= 4 && gridY <= 19;
    if (contained) {
      if (difference > 3) insideChanged++;
      const luminance = (first.pixels[offset]! + first.pixels[offset + 1]! + first.pixels[offset + 2]!) / 3;
      if (difference > 35 && luminance > 150) insideBright++;
      if (difference > 20 && first.pixels[offset + 2]! >= first.pixels[offset]!) coolArcPixels++;
    } else if (difference > 1) {
      outsideChanged++;
    }
  }
  assert.ok(insideChanged > 500, `${insideChanged} pixels along the path should show arcs`);
  assert.ok(insideBright > 120, `${insideBright} pixels should show bright lightning cores`);
  assert.ok(coolArcPixels > 150, `${coolArcPixels} pixels should read as cool electric light`);
  assert.equal(outsideChanged, 0);
});

test("arc lightning supports authored color, intensity, speed, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = lightningScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const cool = await renderHeadlessScene({ ...options, scene: base });
  const warm = await renderHeadlessScene({ ...options, scene: lightningScene({ r: 255, g: 170, b: 90 }) });
  assert.notEqual(digest(cool.pixels), digest(warm.pixels));
  const dim = await renderHeadlessScene({ ...options, scene: updateLightning(base, { intensity: 0.1 }) });
  const bright = await renderHeadlessScene({ ...options, scene: updateLightning(base, { intensity: 1 }) });
  assert.notEqual(digest(dim.pixels), digest(bright.pixels));
  const slow = await renderHeadlessScene({ ...options, scene: updateLightning(base, { speed: 0.1 }) });
  const fast = await renderHeadlessScene({ ...options, scene: updateLightning(base, { speed: 1.1 }) });
  assert.notEqual(digest(slow.pixels), digest(fast.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateLightning(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateLightning(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const narrow = await renderHeadlessScene({ ...options, scene: updateLightning(base, { width: 1 }) });
  const wide = await renderHeadlessScene({ ...options, scene: updateLightning(base, { width: 4 }) });
  assert.notEqual(digest(narrow.pixels), digest(wide.pixels));
  const calm = await renderHeadlessScene({ ...options, scene: updateLightning(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateLightning(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(calm.pixels), digest(wild.pixels));
});

test("arc lightning updates live parameters and fades resources in and out", { timeout: 60_000 }, async () => {
  const complete = lightningScene();
  const effectLayer = complete.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const effect = effectLayer.effects[0]!;
  const initial = freezeSceneDocument({
    ...complete,
    layers: complete.layers.map((layer) => layer.id === effectLayer.id ? { ...effectLayer, effects: [] } : layer),
  });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "arc-lightning-lifecycle" });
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

    const changed = { ...effect, color: { r: 210, g: 150, b: 255 }, width: 3, intensity: 0.35, scale: 4.5, speed: 0.65, turbulence: 0.3 };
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
