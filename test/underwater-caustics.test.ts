import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { UnderwaterCausticsEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const UNDERWATER_CAUSTICS: UnderwaterCausticsEffect = {
  id: "underwater-caustics/one",
  kind: "underwater-caustics",
  name: "Underwater Caustics",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 5521,
  color: { r: 118, g: 214, b: 255 },
  opacity: 0.82,
  intensity: 0.72,
  speed: 0.32,
  scale: 3.2,
  turbulence: 0.62,
};

function effectsScene(effect: UnderwaterCausticsEffect = UNDERWATER_CAUSTICS) {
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

test("v1 codec and adapter preserve underwater caustics effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "caustics-scene",
    name: "Caustics scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          underwaterCaustics: {
            id: UNDERWATER_CAUSTICS.id,
            name: UNDERWATER_CAUSTICS.name,
            visible: true,
            vertices: UNDERWATER_CAUSTICS.vertices,
            seed: UNDERWATER_CAUSTICS.seed,
            color: UNDERWATER_CAUSTICS.color,
            opacity: UNDERWATER_CAUSTICS.opacity,
            intensity: UNDERWATER_CAUSTICS.intensity,
            speed: UNDERWATER_CAUSTICS.speed,
            scale: UNDERWATER_CAUSTICS.scale,
            turbulence: UNDERWATER_CAUSTICS.turbulence,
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
    effects: [UNDERWATER_CAUSTICS],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "underwater-caustics" ? { ...effect, intensity: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].underwaterCaustics, {
    ...scene.layers[0].effectsLayer?.effects[0].underwaterCaustics,
    intensity: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("underwater caustics effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...UNDERWATER_CAUSTICS, id: "underwater-caustics/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...UNDERWATER_CAUSTICS, id: "underwater-caustics/two", intensity: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "underwater-caustics/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "underwater-caustics/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...UNDERWATER_CAUSTICS, id: "underwater-caustics/two" });

  for (const effect of [
    { ...UNDERWATER_CAUSTICS, intensity: -0.1 },
    { ...UNDERWATER_CAUSTICS, intensity: 1.1 },
    { ...UNDERWATER_CAUSTICS, speed: 0 },
    { ...UNDERWATER_CAUSTICS, speed: 2.51 },
    { ...UNDERWATER_CAUSTICS, scale: 0 },
    { ...UNDERWATER_CAUSTICS, scale: 12.1 },
    { ...UNDERWATER_CAUSTICS, turbulence: -0.1 },
    { ...UNDERWATER_CAUSTICS, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: UNDERWATER_CAUSTICS.id, effect }).ok, false);
  }
});

test("MCP/cloud underwater caustics tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "caustics-user";
  const campaignId = "caustics-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Caustics Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Caustics Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "underwater-caustics", vertices },
  });
  assert.equal(added.effect.kind, "underwater-caustics");
  assert.equal(added.effect.name, "Underwater Caustics");
  assert.deepEqual(added.effect.color, { r: 118, g: 214, b: 255 });
  assert.equal(added.effect.opacity, 0.82);
  assert.equal(added.effect.intensity, 0.72);
  assert.equal(added.effect.speed, 0.32);
  assert.equal(added.effect.scale, 3.2);
  assert.equal(added.effect.turbulence, 0.62);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Shallows", intensity: 0.55, speed: 0.6, scale: 3.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "underwater-caustics");
  assert.equal(updated.effect.name, "Shallows");
  assert.equal(updated.effect.intensity, 0.55);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "underwater-caustics", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for underwater-caustics effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for underwater-caustics effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { intensity: 1.2 },
    }),
    /intensity must be between 0 and 1/,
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

test("MCP/cloud effect inputs accept water-caustics and caustics aliases", async () => {
  const userId = "caustics-alias-user";
  const campaignId = "caustics-alias-campaign";
  const store = new MemoryCloudBlobStore();
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Alias Caustics Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  const created = await createCloudScene({ store, userId, campaignId, name: "Fountain Court" });
  const vertices = [{ x: 4, y: 3 }, { x: 8, y: 3 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
  for (const kind of ["water-caustics", "caustics"] as const) {
    const added = await addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind, name: `Fountain ${kind}`, vertices },
    });
    assert.equal(added.effect.kind, "underwater-caustics");
    assert.equal(added.effect.intensity, 0.72);
    assert.equal(added.effect.speed, 0.32);
    assert.equal(added.effect.scale, 3.2);
    assert.equal(added.effect.turbulence, 0.62);
    await removeCloudSceneEffect({ store, userId, sceneKey: created.sceneKey, effectId: added.effect.id });
  }
});
