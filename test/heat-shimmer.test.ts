import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { HeatShimmerEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const HEAT_SHIMMER: HeatShimmerEffect = {
  id: "heat-shimmer/one",
  kind: "heat-shimmer",
  name: "Heat Shimmer",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 5521,
  color: { r: 255, g: 232, b: 196 },
  opacity: 0.82,
  intensity: 0.62,
  speed: 0.42,
  scale: 2.4,
  turbulence: 0.68,
};

function effectsScene(effect: HeatShimmerEffect = HEAT_SHIMMER) {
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

test("v1 codec and adapter preserve heat shimmer effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "heat-scene",
    name: "Heat scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          heatShimmer: {
            id: HEAT_SHIMMER.id,
            name: HEAT_SHIMMER.name,
            visible: true,
            vertices: HEAT_SHIMMER.vertices,
            seed: HEAT_SHIMMER.seed,
            color: HEAT_SHIMMER.color,
            opacity: HEAT_SHIMMER.opacity,
            intensity: HEAT_SHIMMER.intensity,
            speed: HEAT_SHIMMER.speed,
            scale: HEAT_SHIMMER.scale,
            turbulence: HEAT_SHIMMER.turbulence,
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
    effects: [HEAT_SHIMMER],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "heat-shimmer" ? { ...effect, intensity: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].heatShimmer, {
    ...scene.layers[0].effectsLayer?.effects[0].heatShimmer,
    intensity: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("heat shimmer effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...HEAT_SHIMMER, id: "heat-shimmer/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...HEAT_SHIMMER, id: "heat-shimmer/two", intensity: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "heat-shimmer/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "heat-shimmer/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...HEAT_SHIMMER, id: "heat-shimmer/two" });

  for (const effect of [
    { ...HEAT_SHIMMER, intensity: -0.1 },
    { ...HEAT_SHIMMER, intensity: 1.1 },
    { ...HEAT_SHIMMER, speed: 0 },
    { ...HEAT_SHIMMER, speed: 2.51 },
    { ...HEAT_SHIMMER, scale: 0 },
    { ...HEAT_SHIMMER, scale: 12.1 },
    { ...HEAT_SHIMMER, turbulence: -0.1 },
    { ...HEAT_SHIMMER, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: HEAT_SHIMMER.id, effect }).ok, false);
  }
});

test("MCP/cloud heat shimmer tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "heat-user";
  const campaignId = "heat-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Heat Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Forge" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "heat-shimmer", vertices },
  });
  assert.equal(added.effect.kind, "heat-shimmer");
  assert.equal(added.effect.name, "Heat Shimmer");
  assert.deepEqual(added.effect.color, { r: 255, g: 232, b: 196 });
  assert.equal(added.effect.opacity, 0.82);
  assert.equal(added.effect.intensity, 0.62);
  assert.equal(added.effect.speed, 0.42);
  assert.equal(added.effect.scale, 2.4);
  assert.equal(added.effect.turbulence, 0.68);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Heat Haze", intensity: 0.45, speed: 0.6, scale: 3.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "heat-shimmer");
  assert.equal(updated.effect.name, "Heat Haze");
  assert.equal(updated.effect.intensity, 0.45);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "heat-shimmer", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for heat-shimmer effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for heat-shimmer effects/,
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

test("MCP/cloud effect inputs accept heat shimmer aliases", async () => {
  const userId = "heat-alias-user";
  const campaignId = "heat-alias-campaign";
  const store = new MemoryCloudBlobStore();
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Alias Heat Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  const created = await createCloudScene({ store, userId, campaignId, name: "Forge Floor" });
  const vertices = [{ x: 4, y: 3 }, { x: 8, y: 3 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
  for (const kind of ["heat-haze", "heat-distortion", "mirage", "thermal-haze", "hot-air"] as const) {
    const added = await addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind, name: `Haze ${kind}`, vertices },
    });
    assert.equal(added.effect.kind, "heat-shimmer");
    assert.equal(added.effect.intensity, 0.62);
    assert.equal(added.effect.speed, 0.42);
    assert.equal(added.effect.scale, 2.4);
    assert.equal(added.effect.turbulence, 0.68);
    await removeCloudSceneEffect({ store, userId, sceneKey: created.sceneKey, effectId: added.effect.id });
  }
});
