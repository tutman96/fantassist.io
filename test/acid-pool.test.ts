import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { AcidPoolEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const ACID_POOL: AcidPoolEffect = {
  id: "acid-pool/one",
  kind: "acid-pool",
  name: "Acid Pool",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 8231,
  color: { r: 118, g: 222, b: 74 },
  opacity: 0.86,
  bubbles: 0.6,
  speed: 0.34,
  scale: 2.4,
  turbulence: 0.72,
};

function effectsScene(effect: AcidPoolEffect = ACID_POOL) {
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

test("v1 codec and adapter preserve acid pool effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "acid-scene",
    name: "Acid scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          acidPool: {
            id: ACID_POOL.id,
            name: ACID_POOL.name,
            visible: true,
            vertices: ACID_POOL.vertices,
            seed: ACID_POOL.seed,
            color: ACID_POOL.color,
            opacity: ACID_POOL.opacity,
            bubbles: ACID_POOL.bubbles,
            speed: ACID_POOL.speed,
            scale: ACID_POOL.scale,
            turbulence: ACID_POOL.turbulence,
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
    effects: [ACID_POOL],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "acid-pool" ? { ...effect, bubbles: 0.4, speed: 0.7, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].acidPool, {
    ...scene.layers[0].effectsLayer?.effects[0].acidPool,
    bubbles: 0.4,
    speed: 0.7,
    visible: false,
  });
});

test("acid pool effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...ACID_POOL, id: "acid-pool/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...ACID_POOL, id: "acid-pool/two", bubbles: 0.35, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "acid-pool/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "acid-pool/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...ACID_POOL, id: "acid-pool/two" });

  for (const effect of [
    { ...ACID_POOL, bubbles: -0.1 },
    { ...ACID_POOL, bubbles: 1.1 },
    { ...ACID_POOL, speed: 0 },
    { ...ACID_POOL, speed: 2.51 },
    { ...ACID_POOL, scale: 0 },
    { ...ACID_POOL, scale: 12.1 },
    { ...ACID_POOL, turbulence: -0.1 },
    { ...ACID_POOL, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: ACID_POOL.id, effect }).ok, false);
  }
});

test("MCP/cloud acid pool tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "acid-user";
  const campaignId = "acid-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Acid Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Acid Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "acid-pool", vertices },
  });
  assert.equal(added.effect.kind, "acid-pool");
  assert.equal(added.effect.name, "Acid Pool");
  assert.deepEqual(added.effect.color, { r: 118, g: 222, b: 74 });
  assert.equal(added.effect.opacity, 0.86);
  assert.equal(added.effect.bubbles, 0.6);
  assert.equal(added.effect.speed, 0.34);
  assert.equal(added.effect.scale, 2.4);
  assert.equal(added.effect.turbulence, 0.72);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Deep Acid", bubbles: 0.4, speed: 0.75, scale: 3.5, turbulence: 0.4 },
  });
  assert.equal(updated.effect.kind, "acid-pool");
  assert.equal(updated.effect.name, "Deep Acid");
  assert.equal(updated.effect.bubbles, 0.4);
  assert.equal(updated.effect.speed, 0.75);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.4);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "acid-pool", vertices, width: 1 },
    }),
    /width is not valid for acid-pool effects/,
  );
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "acid-pool", vertices, coverage: 0.5 },
    }),
    /coverage is not valid for acid-pool effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { dropSize: 0.4 },
    }),
    /dropSize is not valid for acid-pool effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { bubbles: 1.2 },
    }),
    /bubbles must be between 0 and 1/,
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
