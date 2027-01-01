import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { FirefliesEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const FIREFLIES: FirefliesEffect = {
  id: "fireflies/one",
  kind: "fireflies",
  name: "Fireflies",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 5281,
  color: { r: 224, g: 255, b: 122 },
  opacity: 0.9,
  density: 0.35,
  speed: 0.9,
  particleSize: 0.09,
};

function effectsScene(effect: FirefliesEffect = FIREFLIES) {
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

test("v1 codec and adapter preserve fireflies effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "fireflies-scene",
    name: "Fireflies scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          fireflies: {
            id: FIREFLIES.id,
            name: FIREFLIES.name,
            visible: true,
            vertices: FIREFLIES.vertices,
            seed: FIREFLIES.seed,
            color: FIREFLIES.color,
            opacity: FIREFLIES.opacity,
            density: FIREFLIES.density,
            speed: FIREFLIES.speed,
            particleSize: FIREFLIES.particleSize,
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
    effects: [FIREFLIES],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "fireflies" ? { ...effect, density: 0.8, particleSize: 0.2, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].fireflies, {
    ...scene.layers[0].effectsLayer?.effects[0].fireflies,
    density: 0.8,
    particleSize: 0.2,
    visible: false,
  });
});

test("fireflies validate particle parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...FIREFLIES, id: "fireflies/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...FIREFLIES, id: "fireflies/two", density: 1.2, speed: 1.6, particleSize: 0.2 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "fireflies/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "fireflies/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...FIREFLIES, id: "fireflies/two" });

  for (const effect of [
    { ...FIREFLIES, seed: -1 },
    { ...FIREFLIES, density: -0.1 },
    { ...FIREFLIES, speed: 0 },
    { ...FIREFLIES, particleSize: 0 },
    { ...FIREFLIES, particleSize: Number.POSITIVE_INFINITY },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: FIREFLIES.id, effect }).ok, false);
  }
});

test("MCP/cloud fireflies tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "fireflies-user";
  const campaignId = "fireflies-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Fireflies Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Fireflies Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "fireflies", vertices },
  });
  assert.equal(added.effect.kind, "fireflies");
  assert.equal(added.effect.name, "Fireflies");
  assert.deepEqual(added.effect.color, { r: 224, g: 255, b: 122 });
  assert.equal(added.effect.opacity, 0.9);
  assert.equal(added.effect.density, 0.35);
  assert.equal(added.effect.speed, 0.9);
  assert.equal(added.effect.particleSize, 0.09);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Meadow Lights", density: 0.8, speed: 1.5, particleSize: 0.18 },
  });
  assert.equal(updated.effect.kind, "fireflies");
  assert.equal(updated.effect.name, "Meadow Lights");
  assert.equal(updated.effect.density, 0.8);
  assert.equal(updated.effect.speed, 1.5);
  assert.equal(updated.effect.particleSize, 0.18);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "fireflies", vertices, coverage: 0.5 },
    }),
    /coverage is not valid for fireflies effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { dropSize: 0.4 },
    }),
    /dropSize is not valid for fireflies effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { density: 10 },
    }),
    /density must be between 0.1 and 6/,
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
