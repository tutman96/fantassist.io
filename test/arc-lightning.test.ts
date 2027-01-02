import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { ArcLightningEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const ARC_LIGHTNING: ArcLightningEffect = {
  id: "arc-lightning/one",
  kind: "arc-lightning",
  name: "Arc Lightning",
  visible: true,
  vertices: [{ x: 2, y: 5 }, { x: 6, y: 2 }, { x: 10, y: 7 }],
  seed: 5521,
  color: { r: 160, g: 220, b: 255 },
  opacity: 0.95,
  width: 1.6,
  intensity: 0.88,
  speed: 0.85,
  scale: 3.2,
  turbulence: 0.68,
};

function effectsScene(effect: ArcLightningEffect = ARC_LIGHTNING) {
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

test("v1 codec and adapter preserve arc lightning effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "arc-scene",
    name: "Arc scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          arcLightning: {
            id: ARC_LIGHTNING.id,
            name: ARC_LIGHTNING.name,
            visible: true,
            vertices: ARC_LIGHTNING.vertices,
            seed: ARC_LIGHTNING.seed,
            color: ARC_LIGHTNING.color,
            opacity: ARC_LIGHTNING.opacity,
            width: ARC_LIGHTNING.width,
            intensity: ARC_LIGHTNING.intensity,
            speed: ARC_LIGHTNING.speed,
            scale: ARC_LIGHTNING.scale,
            turbulence: ARC_LIGHTNING.turbulence,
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
    effects: [ARC_LIGHTNING],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "arc-lightning" ? { ...effect, intensity: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].arcLightning, {
    ...scene.layers[0].effectsLayer?.effects[0].arcLightning,
    intensity: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("arc lightning effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...ARC_LIGHTNING, id: "arc-lightning/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...ARC_LIGHTNING, id: "arc-lightning/two", width: 2.4, intensity: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "arc-lightning/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "arc-lightning/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...ARC_LIGHTNING, id: "arc-lightning/two" });

  for (const effect of [
    { ...ARC_LIGHTNING, width: 0.05 },
    { ...ARC_LIGHTNING, width: 6.1 },
    { ...ARC_LIGHTNING, intensity: -0.1 },
    { ...ARC_LIGHTNING, intensity: 1.1 },
    { ...ARC_LIGHTNING, speed: 0 },
    { ...ARC_LIGHTNING, speed: 2.51 },
    { ...ARC_LIGHTNING, scale: 0 },
    { ...ARC_LIGHTNING, scale: 12.1 },
    { ...ARC_LIGHTNING, turbulence: -0.1 },
    { ...ARC_LIGHTNING, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: ARC_LIGHTNING.id, effect }).ok, false);
  }
});

test("MCP/cloud arc lightning tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "arc-user";
  const campaignId = "arc-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Arc Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Storm Court" });
  const vertices = [{ x: 4, y: 6 }, { x: 8, y: 3 }, { x: 12, y: 8 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "arc-lightning", vertices },
  });
  assert.equal(added.effect.kind, "arc-lightning");
  assert.equal(added.effect.name, "Arc Lightning");
  assert.deepEqual(added.effect.color, { r: 160, g: 220, b: 255 });
  assert.equal(added.effect.opacity, 0.95);
  assert.equal(added.effect.width, 1.6);
  assert.equal(added.effect.intensity, 0.88);
  assert.equal(added.effect.speed, 0.85);
  assert.equal(added.effect.scale, 3.2);
  assert.equal(added.effect.turbulence, 0.68);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Thunder", width: 2.5, intensity: 0.45, speed: 0.6, scale: 4.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "arc-lightning");
  assert.equal(updated.effect.name, "Thunder");
  assert.equal(updated.effect.width, 2.5);
  assert.equal(updated.effect.intensity, 0.45);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 4.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "arc-lightning", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for arc-lightning effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for arc-lightning effects/,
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
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { width: 7 },
    }),
    /width must be between 0.1 and 6/,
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

test("MCP/cloud effect inputs accept arc lightning aliases", async () => {
  const userId = "arc-alias-user";
  const campaignId = "arc-alias-campaign";
  const store = new MemoryCloudBlobStore();
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Alias Arc Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  const created = await createCloudScene({ store, userId, campaignId, name: "Storm Court" });
  const vertices = [{ x: 4, y: 4 }, { x: 8, y: 6 }];
  for (const kind of ["lightning", "electric-arc", "thunder", "thunderbolt", "lightning-storm", "chain-lightning", "arcLightning"] as const) {
    const added = await addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind, name: `Bolt ${kind}`, vertices },
    });
    assert.equal(added.effect.kind, "arc-lightning");
    assert.equal(added.effect.width, 1.6);
    assert.equal(added.effect.intensity, 0.88);
    assert.equal(added.effect.speed, 0.85);
    assert.equal(added.effect.scale, 3.2);
    assert.equal(added.effect.turbulence, 0.68);
    await removeCloudSceneEffect({ store, userId, sceneKey: created.sceneKey, effectId: added.effect.id });
  }
});
