import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { PortalEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const PORTAL: PortalEffect = {
  id: "portal/one",
  kind: "portal",
  name: "Portal",
  visible: true,
  position: { x: 6, y: 5 },
  radius: 2.5,
  seed: 7361,
  color: { r: 112, g: 62, b: 255 },
  opacity: 0.92,
  swirl: 0.7,
  rim: 0.55,
  speed: 0.35,
  turbulence: 0.6,
};

function effectsScene(effect: PortalEffect = PORTAL) {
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

test("v1 codec and adapter preserve portal effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "portal-scene",
    name: "Portal scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          portal: {
            id: PORTAL.id,
            name: PORTAL.name,
            visible: true,
            position: PORTAL.position,
            radius: PORTAL.radius,
            seed: PORTAL.seed,
            color: PORTAL.color,
            opacity: PORTAL.opacity,
            swirl: PORTAL.swirl,
            rim: PORTAL.rim,
            speed: PORTAL.speed,
            turbulence: PORTAL.turbulence,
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
    effects: [PORTAL],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "portal" ? { ...effect, position: { x: 7, y: 4 }, radius: 3.5, swirl: 0.25, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].portal, {
    ...scene.layers[0].effectsLayer?.effects[0].portal,
    position: { x: 7, y: 4 },
    radius: 3.5,
    swirl: 0.25,
    visible: false,
  });
});

test("portal effects validate point parameters, author with drag-radius, and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  const draft = { ...PORTAL, id: "portal/two", position: { x: 0, y: 0 }, radius: 2.5 };
  const token = engine.beginEffect("effects", draft, { x: 4, y: 3 });
  assert.equal(engine.getSnapshot().effectDrawingActive, true);
  engine.updateEffectCursor(token, { x: 6, y: 3 });
  assert.deepEqual(engine.commitEffect(token), { ok: true, changed: true, revision: 1 });
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "portal/two");
  };
  const authored = current();
  assert.ok(authored?.kind === "portal");
  assert.deepEqual(authored.position, { x: 4, y: 3 });
  assert.equal(authored.radius, 2);
  engine.undo();
  assert.equal(current(), undefined);

  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...PORTAL, id: "portal/three" } }), {
    ok: true, changed: true, revision: 3,
  });
  const updated = { ...PORTAL, id: "portal/three", position: { x: 9, y: 8 }, radius: 4, swirl: 0.3, rim: 0.8 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "portal/three", effect: updated }).ok, true);
  const updatedCurrent = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "portal/three");
  };
  assert.deepEqual(updatedCurrent(), updated);
  engine.undo();
  assert.deepEqual(updatedCurrent(), { ...PORTAL, id: "portal/three" });

  for (const effect of [
    { ...PORTAL, radius: 0.4 },
    { ...PORTAL, radius: 20.1 },
    { ...PORTAL, swirl: -0.1 },
    { ...PORTAL, swirl: 1.1 },
    { ...PORTAL, rim: -0.1 },
    { ...PORTAL, rim: 1.1 },
    { ...PORTAL, speed: 0 },
    { ...PORTAL, speed: 2.51 },
    { ...PORTAL, turbulence: -0.1 },
    { ...PORTAL, turbulence: 1.1 },
    { ...PORTAL, position: { x: Number.NaN, y: 0 } },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: PORTAL.id, effect }).ok, false);
  }
});

test("selected portal can be moved and resized from the canvas interaction", () => {
  const base = effectsScene(PORTAL);
  const engine = createSceneEngine(freezeSceneDocument({ ...base, table: { ...base.table, displayGrid: true } }));
  engine.dispatch({ type: "effect.selection.set", selection: { layerId: "effects", effectId: PORTAL.id } });

  const center = { x: 6, y: 5 };
  const move = engine.beginEffectSelectionInteraction(center, 20);
  assert.equal(move.handled, true);
  assert.ok(move.token);
  engine.updateEffectSelectionInteraction(move.token, { x: 8, y: 6 });
  assert.deepEqual(engine.commitPreview(move.token), { ok: true, changed: true, revision: 1 });
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects[0];
  };
  const moved = current();
  assert.ok(moved.kind === "portal");
  assert.deepEqual(moved.position, { x: 8, y: 6 });

  const rim = { x: 8 + moved.radius, y: 6 };
  const resize = engine.beginEffectSelectionInteraction(rim, 20);
  assert.equal(resize.handled, true);
  assert.ok(resize.token);
  engine.updateEffectSelectionInteraction(resize.token, { x: 8 + 4.94, y: 6.04 });
  assert.deepEqual(engine.commitPreview(resize.token), { ok: true, changed: true, revision: 2 });
  const resized = current();
  assert.ok(resized.kind === "portal");
  assert.equal(resized.radius, 5);
});

test("portal radius snaps to grid lines while authoring and resizing", () => {
  const base = effectsScene(PORTAL);
  const engine = createSceneEngine(freezeSceneDocument({ ...base, table: { ...base.table, displayGrid: true } }));
  const draft = { ...PORTAL, id: "portal/snap", position: { x: 0, y: 0 } };
  const token = engine.beginEffect("effects", draft, { x: 4, y: 3 });
  engine.updateEffectCursor(token, { x: 6.7, y: 3 });
  assert.equal(engine.getSnapshot().gridSnapPoint, null);
  engine.updateEffectCursor(token, { x: 6.94, y: 3.04 });
  assert.deepEqual(engine.getSnapshot().gridSnapPoint, { x: 7, y: 3 });
  assert.deepEqual(engine.commitEffect(token), { ok: true, changed: true, revision: 1 });
  const created = engine.getSnapshot().scene.layers[1];
  assert.ok(created.type === "effects");
  const portal = created.effects.find((effect) => effect.id === "portal/snap");
  assert.ok(portal?.kind === "portal");
  assert.equal(portal.radius, 3);

  engine.dispatch({ type: "effect.selection.set", selection: { layerId: "effects", effectId: portal.id } });
  const resize = engine.beginEffectSelectionInteraction({ x: 4 + 3, y: 3 }, 20);
  assert.ok(resize.token);
  engine.updateEffectSelectionInteraction(resize.token, { x: 4 + 4.35, y: 3.1 });
  assert.equal(engine.getSnapshot().gridSnapPoint, null);
  engine.updateEffectSelectionInteraction(resize.token, { x: 4 + 4.94, y: 3.04 });
  assert.deepEqual(engine.getSnapshot().gridSnapPoint, { x: 9, y: 3 });
  assert.deepEqual(engine.commitPreview(resize.token), { ok: true, changed: true, revision: 2 });
  const resizedLayer = engine.getSnapshot().scene.layers[1];
  assert.ok(resizedLayer.type === "effects");
  const resized = resizedLayer.effects.find((effect) => effect.id === "portal/snap");
  assert.ok(resized?.kind === "portal");
  assert.equal(resized.radius, 5);
});

test("MCP/cloud portal tools apply defaults, persist point updates, validate keys, and remove", async () => {
  const userId = "portal-user";
  const campaignId = "portal-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Portal Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Portal Scene" });
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "portal", position: { x: 5, y: 4 } },
  });
  assert.equal(added.effect.kind, "portal");
  assert.equal(added.effect.name, "Portal");
  assert.deepEqual(added.effect.color, { r: 112, g: 62, b: 255 });
  assert.equal(added.effect.opacity, 0.92);
  assert.deepEqual(added.effect.position, { x: 5, y: 4 });
  assert.equal(added.effect.radius, 2.5);
  assert.equal(added.effect.swirl, 0.7);
  assert.equal(added.effect.rim, 0.55);
  assert.equal(added.effect.speed, 0.35);
  assert.equal(added.effect.turbulence, 0.6);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Moon Gate", position: { x: 7, y: 6 }, radius: 4, swirl: 0.4, rim: 0.8, speed: 0.6, turbulence: 0.3 },
  });
  assert.equal(updated.effect.kind, "portal");
  assert.equal(updated.effect.name, "Moon Gate");
  assert.deepEqual(updated.effect.position, { x: 7, y: 6 });
  assert.equal(updated.effect.radius, 4);
  assert.equal(updated.effect.swirl, 0.4);
  assert.equal(updated.effect.rim, 0.8);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.turbulence, 0.3);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "portal" },
    }),
    /Portal position must have x and y coordinates/,
  );
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "portal", position: { x: 1, y: 1 }, bubbles: 0.5 },
    }),
    /bubbles is not valid for portal effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { radius: 25 },
    }),
    /radius must be between 0.5 and 20/,
  );
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "rain", vertices: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }], position: { x: 1, y: 1 } },
    }),
    /position is not valid for rain effects/,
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
