import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { LavaPoolEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const LAVA_POOL: LavaPoolEffect = {
  id: "lava-pool/one",
  kind: "lava-pool",
  name: "Lava Pool",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 7361,
  color: { r: 255, g: 94, b: 24 },
  opacity: 0.95,
  crust: 0.58,
  speed: 0.22,
  scale: 2.6,
  turbulence: 0.65,
  minTemperature: 400,
  maxTemperature: 6000,
};

function effectsScene(effect: LavaPoolEffect = LAVA_POOL) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    layers: [
      base.layers[0],
      { id: "effects", name: "Effects", type: "effects", visible: true, effects: [effect] },
      base.layers[1],
    ],
  });
}

test("v1 codec and adapter preserve lava pool effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "lava-scene",
    name: "Lava scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          lavaPool: {
            id: LAVA_POOL.id,
            name: LAVA_POOL.name,
            visible: true,
            vertices: LAVA_POOL.vertices,
            seed: LAVA_POOL.seed,
            color: LAVA_POOL.color,
            opacity: LAVA_POOL.opacity,
            crust: LAVA_POOL.crust,
            speed: LAVA_POOL.speed,
            scale: LAVA_POOL.scale,
            turbulence: LAVA_POOL.turbulence,
            minTemperature: LAVA_POOL.minTemperature,
            maxTemperature: LAVA_POOL.maxTemperature,
          },
        }],
      },
    }],
  };
  const decoded = decodeV1Scene(encodeV1Scene(scene));
  assert.deepEqual(decoded, scene);
  const document = projectV1Scene(scene);
  assert.deepEqual(document.layers[0], {
    id: "effects",
    name: "Effects",
    type: "effects",
    visible: true,
    effects: [LAVA_POOL],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "lava-pool" ? { ...effect, crust: 0.3, speed: 0.7, minTemperature: 600, maxTemperature: 5000, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].lavaPool, {
    ...scene.layers[0].effectsLayer?.effects[0].lavaPool,
    crust: 0.3,
    speed: 0.7,
    minTemperature: 600,
    maxTemperature: 5000,
    visible: false,
  });
});

test("lava pool effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...LAVA_POOL, id: "lava-pool/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...LAVA_POOL, id: "lava-pool/two", crust: 0.35, scale: 4.5, turbulence: 0.35, minTemperature: 600, maxTemperature: 5000 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "lava-pool/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "lava-pool/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...LAVA_POOL, id: "lava-pool/two" });

  for (const effect of [
    { ...LAVA_POOL, crust: -0.1 },
    { ...LAVA_POOL, crust: 1.1 },
    { ...LAVA_POOL, speed: 0 },
    { ...LAVA_POOL, speed: 2.51 },
    { ...LAVA_POOL, scale: 0 },
    { ...LAVA_POOL, scale: 12.1 },
    { ...LAVA_POOL, turbulence: -0.1 },
    { ...LAVA_POOL, turbulence: 1.1 },
    { ...LAVA_POOL, minTemperature: 300 },
    { ...LAVA_POOL, maxTemperature: 10001 },
    { ...LAVA_POOL, minTemperature: 6000, maxTemperature: 4000 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: LAVA_POOL.id, effect }).ok, false);
  }
});

test("MCP/cloud lava pool tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "lava-user";
  const campaignId = "lava-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Lava Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Lava Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "lava-pool", vertices },
  });
  assert.equal(added.effect.kind, "lava-pool");
  assert.equal(added.effect.name, "Lava Pool");
  assert.deepEqual(added.effect.color, { r: 255, g: 94, b: 24 });
  assert.equal(added.effect.opacity, 0.95);
  assert.equal(added.effect.crust, 0.58);
  assert.equal(added.effect.speed, 0.22);
  assert.equal(added.effect.scale, 2.6);
  assert.equal(added.effect.turbulence, 0.65);
  assert.equal(added.effect.minTemperature, 400);
  assert.equal(added.effect.maxTemperature, 6000);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Molten Caldera", crust: 0.75, speed: 0.7, scale: 3.5, turbulence: 0.4, minTemperature: 600, maxTemperature: 4500 },
  });
  assert.equal(updated.effect.kind, "lava-pool");
  assert.equal(updated.effect.name, "Molten Caldera");
  assert.equal(updated.effect.crust, 0.75);
  assert.equal(updated.effect.speed, 0.7);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.4);
  assert.equal(updated.effect.minTemperature, 600);
  assert.equal(updated.effect.maxTemperature, 4500);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "lava-pool", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for lava-pool effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { dropSize: 0.4 },
    }),
    /dropSize is not valid for lava-pool effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { crust: 1.2 },
    }),
    /crust must be between 0 and 1/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { minTemperature: 5000, maxTemperature: 4000 },
    }),
    /minTemperature must be less than maxTemperature/,
  );

  const removed = await removeCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
  });
  const state = await getCloudSceneState(store, userId, created.sceneKey);
  assert.equal(removed.removedEffectId, added.effect.id);
  const effectsLayer = state.layers.find((layer) => layer.type === "effects");
  assert.ok(effectsLayer && effectsLayer.type === "effects");
  assert.deepEqual(effectsLayer.effects, []);
});
