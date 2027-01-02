import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { RgbShiftEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const RGB_SHIFT: RgbShiftEffect = {
  id: "rgb-shift/one",
  kind: "rgb-shift",
  name: "RGB Shift",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 5521,
  color: { r: 255, g: 255, b: 255 },
  opacity: 0.9,
  intensity: 0.74,
  speed: 0.54,
  scale: 2.2,
  turbulence: 0.74,
};

function effectsScene(effect: RgbShiftEffect = RGB_SHIFT) {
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

test("v1 codec and adapter preserve rgb shift effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "rgb-scene",
    name: "RGB scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          rgbShift: {
            id: RGB_SHIFT.id,
            name: RGB_SHIFT.name,
            visible: true,
            vertices: RGB_SHIFT.vertices,
            seed: RGB_SHIFT.seed,
            color: RGB_SHIFT.color,
            opacity: RGB_SHIFT.opacity,
            intensity: RGB_SHIFT.intensity,
            speed: RGB_SHIFT.speed,
            scale: RGB_SHIFT.scale,
            turbulence: RGB_SHIFT.turbulence,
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
    effects: [RGB_SHIFT],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "rgb-shift" ? { ...effect, intensity: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].rgbShift, {
    ...scene.layers[0].effectsLayer?.effects[0].rgbShift,
    intensity: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("rgb shift effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...RGB_SHIFT, id: "rgb-shift/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...RGB_SHIFT, id: "rgb-shift/two", intensity: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "rgb-shift/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "rgb-shift/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...RGB_SHIFT, id: "rgb-shift/two" });

  for (const effect of [
    { ...RGB_SHIFT, intensity: -0.1 },
    { ...RGB_SHIFT, intensity: 1.1 },
    { ...RGB_SHIFT, speed: 0 },
    { ...RGB_SHIFT, speed: 2.51 },
    { ...RGB_SHIFT, scale: 0 },
    { ...RGB_SHIFT, scale: 12.1 },
    { ...RGB_SHIFT, turbulence: -0.1 },
    { ...RGB_SHIFT, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: RGB_SHIFT.id, effect }).ok, false);
  }
});

test("effect.move reorders effects within an effects layer and preserves history", () => {
  const engine = createSceneEngine(effectsScene());
  const second = { ...RGB_SHIFT, id: "rgb-shift/two" };
  assert.equal(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: second }).ok, true);
  assert.deepEqual(engine.dispatch({ type: "effect.move", layerId: "effects", effectId: RGB_SHIFT.id, toIndex: 1 }), {
    ok: true, changed: true, revision: 2,
  });
  const order = () => {
    const layer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === "effects");
    assert.ok(layer && layer.type === "effects");
    return layer.effects.map((effect) => effect.id);
  };
  assert.deepEqual(order(), ["rgb-shift/two", "rgb-shift/one"]);
  const unchanged = engine.dispatch({ type: "effect.move", layerId: "effects", effectId: RGB_SHIFT.id, toIndex: 1 });
  assert.ok(unchanged.ok);
  assert.equal(unchanged.changed, false);
  engine.undo();
  assert.deepEqual(order(), ["rgb-shift/one", "rgb-shift/two"]);
  engine.redo();
  assert.deepEqual(order(), ["rgb-shift/two", "rgb-shift/one"]);
  assert.equal(engine.dispatch({ type: "effect.move", layerId: "effects", effectId: "missing", toIndex: 0 }).ok, false);
});

test("MCP/cloud rgb shift tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "rgb-user";
  const campaignId = "rgb-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "RGB Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Prism Hall" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "rgb-shift", vertices },
  });
  assert.equal(added.effect.kind, "rgb-shift");
  assert.equal(added.effect.name, "RGB Shift");
  assert.deepEqual(added.effect.color, { r: 255, g: 255, b: 255 });
  assert.equal(added.effect.opacity, 0.9);
  assert.equal(added.effect.intensity, 0.74);
  assert.equal(added.effect.speed, 0.54);
  assert.equal(added.effect.scale, 2.2);
  assert.equal(added.effect.turbulence, 0.74);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Prism Fault", intensity: 0.45, speed: 0.6, scale: 3.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "rgb-shift");
  assert.equal(updated.effect.name, "Prism Fault");
  assert.equal(updated.effect.intensity, 0.45);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 3.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "rgb-shift", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for rgb-shift effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for rgb-shift effects/,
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

test("MCP/cloud effect inputs accept rgb shift aliases", async () => {
  const userId = "rgb-alias-user";
  const campaignId = "rgb-alias-campaign";
  const store = new MemoryCloudBlobStore();
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Alias RGB Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  const created = await createCloudScene({ store, userId, campaignId, name: "Prism Court" });
  const vertices = [{ x: 4, y: 3 }, { x: 8, y: 3 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
  for (const kind of ["chromatic-aberration", "chromatic-shift", "rgb-split", "color-aberration", "prism", "prism_shift", "red-green-blue"] as const) {
    const added = await addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind, name: `Shift ${kind}`, vertices },
    });
    assert.equal(added.effect.kind, "rgb-shift");
    assert.equal(added.effect.intensity, 0.74);
    assert.equal(added.effect.speed, 0.54);
    assert.equal(added.effect.scale, 2.2);
    assert.equal(added.effect.turbulence, 0.74);
    await removeCloudSceneEffect({ store, userId, sceneKey: created.sceneKey, effectId: added.effect.id });
  }
});
