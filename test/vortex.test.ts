import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { VortexEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const VORTEX: VortexEffect = {
  id: "vortex/one",
  kind: "vortex",
  name: "Vortex",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 7361,
  color: { r: 111, g: 190, b: 255 },
  opacity: 0.9,
  swirl: 0.65,
  eyeSize: 0.16,
  clockwise: true,
  speed: 0.34,
  turbulence: 0.64,
};

function effectsScene(effect: VortexEffect = VORTEX) {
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

test("v1 codec and adapter preserve vortex effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "vortex-scene",
    name: "Vortex scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          vortex: {
            id: VORTEX.id,
            name: VORTEX.name,
            visible: true,
            vertices: VORTEX.vertices,
            seed: VORTEX.seed,
            color: VORTEX.color,
            opacity: VORTEX.opacity,
            swirl: VORTEX.swirl,
            speed: VORTEX.speed,
            eyeSize: VORTEX.eyeSize,
            clockwise: VORTEX.clockwise,
            turbulence: VORTEX.turbulence,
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
    effects: [VORTEX],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "vortex" ? { ...effect, swirl: 0.25, eyeSize: 0.3, clockwise: false, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].vortex, {
    ...scene.layers[0].effectsLayer?.effects[0].vortex,
    swirl: 0.25,
    eyeSize: 0.3,
    clockwise: false,
    speed: 0.75,
    visible: false,
  });
});

test("vortex effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...VORTEX, id: "vortex/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...VORTEX, id: "vortex/two", swirl: 0.3, eyeSize: 0.35, clockwise: false, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "vortex/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "vortex/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...VORTEX, id: "vortex/two" });

  for (const effect of [
    { ...VORTEX, swirl: -0.1 },
    { ...VORTEX, swirl: 1.1 },
    { ...VORTEX, speed: 0 },
    { ...VORTEX, speed: 2.51 },
    { ...VORTEX, eyeSize: -0.1 },
    { ...VORTEX, eyeSize: 0.71 },
    { ...VORTEX, clockwise: "yes" as unknown as boolean },
    { ...VORTEX, turbulence: -0.1 },
    { ...VORTEX, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: VORTEX.id, effect }).ok, false);
  }
});

test("MCP/cloud vortex tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "vortex-user";
  const campaignId = "vortex-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Vortex Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Vortex Scene" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "vortex", vertices },
  });
  assert.equal(added.effect.kind, "vortex");
  assert.equal(added.effect.name, "Vortex");
  assert.deepEqual(added.effect.color, { r: 111, g: 190, b: 255 });
  assert.equal(added.effect.opacity, 0.9);
  assert.equal(added.effect.swirl, 0.65);
  assert.equal(added.effect.eyeSize, 0.16);
  assert.equal(added.effect.clockwise, true);
  assert.equal(added.effect.speed, 0.34);
  assert.equal(added.effect.turbulence, 0.64);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Maelstrom", swirl: 0.85, speed: 0.6, eyeSize: 0.45, clockwise: false, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "vortex");
  assert.equal(updated.effect.name, "Maelstrom");
  assert.equal(updated.effect.swirl, 0.85);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.eyeSize, 0.45);
  assert.equal(updated.effect.clockwise, false);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "vortex", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for vortex effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for vortex effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { swirl: 1.2 },
    }),
    /swirl must be between 0 and 1/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { eyeSize: 0.8 },
    }),
    /eyeSize must be between 0 and 0.7/,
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
