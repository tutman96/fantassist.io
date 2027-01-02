import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init, target } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { SceneDocument, SpiderWebsEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createRenderPlan } from "../src/renderer/render-plan";
import { createSceneExecutor } from "../src/renderer/vgpu/scene-executor";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import { renderHeadlessScene } from "../scripts/render-scene";

const digest = (pixels: Uint8Array) => createHash("sha256").update(pixels).digest("hex");

test("spider webs shader anchors a tattered fan and wispy fibers to the first vertex", async () => {
  const shader = (await loadSceneShaders()).spiderWebs.wgsl;
  assert.match(shader, /web_hash/);
  assert.match(shader, /wrap_angle/);
  assert.match(shader, /wedge_span/);
  assert.match(shader, /spoke_count/);
  assert.match(shader, /ring_scale/);
  assert.match(shader, /spoke_present/);
  assert.match(shader, /ring_present/);
  assert.match(shader, /fiber_energy/);
  assert.match(shader, /sheet_energy/);
  assert.match(shader, /polygon_vertices\[0u\]/);
  assert.match(shader, /params\.coverage/);
  assert.match(shader, /params\.color/);
  assert.doesNotMatch(shader, /textureSampleLevel/);
});

const SPIDER_WEBS: SpiderWebsEffect = {
  id: "spider-webs",
  kind: "spider-webs",
  name: "Spider Webs",
  visible: true,
  vertices: [{ x: 8, y: 6 }, { x: 22, y: 6 }, { x: 28, y: 12 }, { x: 20, y: 19 }, { x: 10, y: 17 }, { x: 6, y: 11 }],
  seed: 6241,
  color: { r: 214, g: 230, b: 246 },
  opacity: 0.84,
  coverage: 0.72,
  speed: 0.22,
  scale: 2.6,
  turbulence: 0.42,
};

function webScene(color = SPIDER_WEBS.color, update: Partial<SpiderWebsEffect> = {}) {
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
        effects: [{ ...SPIDER_WEBS, color, ...update }],
      },
      ...base.layers.filter((layer) => layer.type === "fog"),
    ],
  });
}

function withoutEffects(scene: SceneDocument) {
  return freezeSceneDocument({ ...scene, layers: scene.layers.filter((layer) => layer.type !== "effects") });
}

function updateWeb(scene: ReturnType<typeof webScene>, update: Partial<SpiderWebsEffect>) {
  return freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "spider-webs" ? { ...effect, ...update } : effect),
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

test("spider webs deterministically draw silk inside its polygon and sway in place", { timeout: 60_000 }, async () => {
  const scene = webScene();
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
  let insideChanged = 0;
  let brightSilk = 0;
  let outsideChanged = 0;
  for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const offset = (y * size[0] + x) * 4;
    const difference = channelDelta(first.pixels, baseline.pixels, offset);
    const gridX = bounds.left + (x + 0.5) / size[0] * bounds.width;
    const gridY = bounds.top + (y + 0.5) / size[1] * bounds.height;
    const contained = gridX >= 6 && gridX <= 28 && gridY >= 6 && gridY <= 19;
    if (contained) {
      if (difference > 3) insideChanged++;
      const luminance = (first.pixels[offset]! + first.pixels[offset + 1]! + first.pixels[offset + 2]!) / 3;
      if (difference > 20 && luminance > 150) brightSilk++;
    } else if (difference > 1) {
      outsideChanged++;
    }
  }
  assert.ok(insideChanged > 800, `${insideChanged} pixels inside the polygon should show webbing`);
  assert.ok(brightSilk > 150, `${brightSilk} pixels should show bright silk strands`);
  assert.equal(outsideChanged, 0);
});

test("spider webs supports authored color, coverage, speed, scale, and turbulence changes", { timeout: 60_000 }, async () => {
  const base = webScene();
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 2.2 } as const;
  const cool = await renderHeadlessScene({ ...options, scene: base });
  const blue = await renderHeadlessScene({ ...options, scene: webScene({ r: 120, g: 180, b: 255 }) });
  assert.notEqual(digest(cool.pixels), digest(blue.pixels));
  const sparse = await renderHeadlessScene({ ...options, scene: updateWeb(base, { coverage: 0.2 }) });
  const dense = await renderHeadlessScene({ ...options, scene: updateWeb(base, { coverage: 1 }) });
  assert.notEqual(digest(sparse.pixels), digest(dense.pixels));
  const slow = await renderHeadlessScene({ ...options, scene: updateWeb(base, { speed: 0.05 }) });
  const fast = await renderHeadlessScene({ ...options, scene: updateWeb(base, { speed: 1.2 }) });
  assert.notEqual(digest(slow.pixels), digest(fast.pixels));
  const small = await renderHeadlessScene({ ...options, scene: updateWeb(base, { scale: 1.2 }) });
  const large = await renderHeadlessScene({ ...options, scene: updateWeb(base, { scale: 5.5 }) });
  assert.notEqual(digest(small.pixels), digest(large.pixels));
  const tidy = await renderHeadlessScene({ ...options, scene: updateWeb(base, { turbulence: 0.1 }) });
  const wild = await renderHeadlessScene({ ...options, scene: updateWeb(base, { turbulence: 0.95 }) });
  assert.notEqual(digest(tidy.pixels), digest(wild.pixels));
});

test("spider webs emit only from the polygon first vertex", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const assets = base.layers.filter((layer) => layer.type === "assets");
  const vertices = [{ x: 7, y: 5 }, { x: 28, y: 5 }, { x: 28, y: 18 }, { x: 7, y: 18 }];
  const scene = freezeSceneDocument({
    ...base,
    layers: [
      ...assets,
      {
        id: "effects",
        name: "Effects",
        type: "effects",
        visible: true,
        effects: [{ ...SPIDER_WEBS, vertices, coverage: 0.7, scale: 2.4 }],
      },
    ],
  });
  const options = { adapter: "auto", profile: "output", size: [512, 288], time: 2.2 } as const;
  const baseline = await renderHeadlessScene({ ...options, scene: freezeSceneDocument({ ...base, layers: assets }) });
  const rendered = await renderHeadlessScene({ ...options, scene });
  const bounds = getTableBounds(scene.table, DEFAULT_DISPLAY);
  const changedNear = (corner: { x: number; y: number }) => {
    const centerX = (corner.x - bounds.left) / bounds.width * options.size[0];
    const centerY = (corner.y - bounds.top) / bounds.height * options.size[1];
    const radiusPx = 1.4 / bounds.width * options.size[0];
    let changed = 0;
    for (let y = Math.max(0, Math.floor(centerY - radiusPx)); y <= Math.min(options.size[1] - 1, Math.ceil(centerY + radiusPx)); y++) {
      for (let x = Math.max(0, Math.floor(centerX - radiusPx)); x <= Math.min(options.size[0] - 1, Math.ceil(centerX + radiusPx)); x++) {
        const offset = (y * options.size[0] + x) * 4;
        if (channelDelta(rendered.pixels, baseline.pixels, offset) > 4) changed++;
      }
    }
    return changed;
  };
  const [first, topRight, bottomRight, bottomLeft] = vertices;
  assert.ok(changedNear(first!) > 30, `first vertex should anchor a web (${changedNear(first!)} changed pixels)`);
  assert.equal(changedNear(topRight!), 0, "second vertex should stay clear");
  assert.equal(changedNear(bottomRight!), 0, "third vertex should stay clear");
  assert.equal(changedNear(bottomLeft!), 0, "fourth vertex should stay clear");
});

test("spider webs updates live parameters and fades resources in and out", { timeout: 60_000 }, async () => {
  const complete = webScene();
  const effectLayer = complete.layers.find((layer) => layer.type === "effects");
  assert.ok(effectLayer && effectLayer.type === "effects");
  const effect = effectLayer.effects[0]!;
  const initial = freezeSceneDocument({
    ...complete,
    layers: complete.layers.map((layer) => layer.id === effectLayer.id ? { ...effectLayer, effects: [] } : layer),
  });
  const engine = createSceneEngine(initial);
  const gpu = await init({ adapter: "auto", label: "spider-webs-lifecycle" });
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

    const changed = { ...effect, color: { r: 180, g: 200, b: 255 }, coverage: 0.35, scale: 4.5, speed: 0.65, turbulence: 0.3 };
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
