import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { IceFieldEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const ICE_FIELD: IceFieldEffect = {
  id: "ice-field/one",
  kind: "ice-field",
  name: "Ice Field",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 7361,
  color: { r: 146, g: 218, b: 255 },
  opacity: 0.88,
  frost: 0.55,
  speed: 0.24,
  scale: 2.8,
  turbulence: 0.58,
};

function effectsScene(effect: IceFieldEffect = ICE_FIELD) {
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

test("v1 codec and adapter preserve ice field effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "ice-scene",
    name: "Ice scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          iceField: {
            id: ICE_FIELD.id,
            name: ICE_FIELD.name,
            visible: true,
            vertices: ICE_FIELD.vertices,
            seed: ICE_FIELD.seed,
            color: ICE_FIELD.color,
            opacity: ICE_FIELD.opacity,
            frost: ICE_FIELD.frost,
            speed: ICE_FIELD.speed,
            scale: ICE_FIELD.scale,
            turbulence: ICE_FIELD.turbulence,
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
    effects: [ICE_FIELD],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "ice-field" ? { ...effect, frost: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].iceField, {
    ...scene.layers[0].effectsLayer?.effects[0].iceField,
    frost: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("ice field effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...ICE_FIELD, id: "ice-field/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...ICE_FIELD, id: "ice-field/two", frost: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "ice-field/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "ice-field/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...ICE_FIELD, id: "ice-field/two" });

  for (const effect of [
    { ...ICE_FIELD, frost: -0.1 },
    { ...ICE_FIELD, frost: 1.1 },
    { ...ICE_FIELD, speed: 0 },
    { ...ICE_FIELD, speed: 2.51 },
    { ...ICE_FIELD, scale: 0 },
    { ...ICE_FIELD, scale: 12.1 },
    { ...ICE_FIELD, turbulence: -0.1 },
    { ...ICE_FIELD, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: ICE_FIELD.id, effect }).ok, false);
  }
});

test("MCP/cloud ice field tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "ice-user";
  const campaignId = "ice-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Ice Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Ice Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "ice-field", vertices },
  });
  assert.equal(added.effect.kind, "ice-field");
  assert.equal(added.effect.name, "Ice Field");
  assert.deepEqual(added.effect.color, { r: 146, g: 218, b: 255 });
  assert.equal(added.effect.opacity, 0.88);
  assert.equal(added.effect.frost, 0.55);
  assert.equal(added.effect.speed, 0.24);
  assert.equal(added.effect.scale, 2.8);
  assert.equal(added.effect.turbulence, 0.58);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Frozen Caldera", frost: 0.75, speed: 0.6, scale: 3.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "ice-field");
  assert.equal(updated.effect.name, "Frozen Caldera");
  assert.equal(updated.effect.frost, 0.75);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "ice-field", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for ice-field effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { crust: 0.4 },
    }),
    /crust is not valid for ice-field effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 1.2 },
    }),
    /frost must be between 0 and 1/,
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
