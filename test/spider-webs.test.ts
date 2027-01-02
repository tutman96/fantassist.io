import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import { addCloudSceneEffect, removeCloudSceneEffect, updateCloudSceneEffect } from "../src/cloud/server/scene-overlays";
import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { SpiderWebsEffect } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { V1Scene } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const SPIDER_WEBS: SpiderWebsEffect = {
  id: "spider-webs/one",
  kind: "spider-webs",
  name: "Spider Webs",
  visible: true,
  vertices: [{ x: 2, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 2, y: 8 }],
  seed: 6241,
  color: { r: 226, g: 236, b: 240 },
  opacity: 0.84,
  coverage: 0.72,
  speed: 0.22,
  scale: 2.6,
  turbulence: 0.42,
};

function effectsScene(effect: SpiderWebsEffect = SPIDER_WEBS) {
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

test("v1 codec and adapter preserve spider webs effects through projection and patching", () => {
  const scene: V1Scene = {
    id: "web-scene",
    name: "Web scene",
    version: 3,
    layers: [{
      effectsLayer: {
        id: "effects",
        name: "Effects",
        visible: true,
        type: 3,
        effects: [{
          spiderWebs: {
            id: SPIDER_WEBS.id,
            name: SPIDER_WEBS.name,
            visible: true,
            vertices: SPIDER_WEBS.vertices,
            seed: SPIDER_WEBS.seed,
            color: SPIDER_WEBS.color,
            opacity: SPIDER_WEBS.opacity,
            coverage: SPIDER_WEBS.coverage,
            speed: SPIDER_WEBS.speed,
            scale: SPIDER_WEBS.scale,
            turbulence: SPIDER_WEBS.turbulence,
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
    effects: [SPIDER_WEBS],
  });
  const patched = patchV1SceneTransforms(scene, {
    ...document,
    layers: document.layers.map((layer) => layer.type === "effects" ? {
      ...layer,
      effects: layer.effects.map((effect) => effect.kind === "spider-webs" ? { ...effect, coverage: 0.25, speed: 0.75, visible: false } : effect),
    } : layer),
  }, 4);
  assert.equal(patched.version, 4);
  assert.deepEqual(patched.layers[0].effectsLayer?.effects[0].spiderWebs, {
    ...scene.layers[0].effectsLayer?.effects[0].spiderWebs,
    coverage: 0.25,
    speed: 0.75,
    visible: false,
  });
});

test("spider webs effects validate procedural parameters and preserve history", () => {
  const engine = createSceneEngine(effectsScene());
  assert.deepEqual(engine.dispatch({ type: "effect.insert", layerId: "effects", effect: { ...SPIDER_WEBS, id: "spider-webs/two" } }), {
    ok: true, changed: true, revision: 1,
  });
  const updated = { ...SPIDER_WEBS, id: "spider-webs/two", coverage: 0.3, scale: 4.5, turbulence: 0.35 };
  assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: "spider-webs/two", effect: updated }).ok, true);
  const current = () => {
    const layer = engine.getSnapshot().scene.layers[1];
    assert.ok(layer.type === "effects");
    return layer.effects.find((effect) => effect.id === "spider-webs/two");
  };
  assert.deepEqual(current(), updated);
  engine.undo();
  assert.deepEqual(current(), { ...SPIDER_WEBS, id: "spider-webs/two" });

  for (const effect of [
    { ...SPIDER_WEBS, coverage: -0.1 },
    { ...SPIDER_WEBS, coverage: 1.1 },
    { ...SPIDER_WEBS, speed: 0 },
    { ...SPIDER_WEBS, speed: 2.51 },
    { ...SPIDER_WEBS, scale: 0 },
    { ...SPIDER_WEBS, scale: 12.1 },
    { ...SPIDER_WEBS, turbulence: -0.1 },
    { ...SPIDER_WEBS, turbulence: 1.1 },
  ]) {
    assert.equal(engine.dispatch({ type: "effect.update", layerId: "effects", effectId: SPIDER_WEBS.id, effect }).ok, false);
  }
});

test("MCP/cloud spider webs tools apply defaults, persist updates, validate keys, and remove", async () => {
  const userId = "web-user";
  const campaignId = "web-campaign";
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Web Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  const created = await createCloudScene({ store, userId, campaignId, name: "Spider Cave" });
  const vertices = [{ x: 4, y: 3 }, { x: 12, y: 3 }, { x: 12, y: 9 }, { x: 4, y: 9 }];
  const added = await addCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effect: { kind: "spider-webs", vertices },
  });
  assert.equal(added.effect.kind, "spider-webs");
  assert.equal(added.effect.name, "Spider Webs");
  assert.deepEqual(added.effect.color, { r: 226, g: 236, b: 240 });
  assert.equal(added.effect.opacity, 0.84);
  assert.equal(added.effect.coverage, 0.72);
  assert.equal(added.effect.speed, 0.22);
  assert.equal(added.effect.scale, 2.6);
  assert.equal(added.effect.turbulence, 0.42);

  const updated = await updateCloudSceneEffect({
    store,
    userId,
    sceneKey: created.sceneKey,
    effectId: added.effect.id,
    update: { name: "Old Webbing", coverage: 0.4, speed: 0.6, scale: 4.5, turbulence: 0.35 },
  });
  assert.equal(updated.effect.kind, "spider-webs");
  assert.equal(updated.effect.name, "Old Webbing");
  assert.equal(updated.effect.coverage, 0.4);
  assert.equal(updated.effect.speed, 0.6);
  assert.equal(updated.effect.scale, 4.5);
  assert.equal(updated.effect.turbulence, 0.35);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind: "spider-webs", vertices, bubbles: 0.5 },
    }),
    /bubbles is not valid for spider-webs effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { frost: 0.4 },
    }),
    /frost is not valid for spider-webs effects/,
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effectId: added.effect.id,
      update: { coverage: 1.2 },
    }),
    /coverage must be between 0 and 1/,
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

test("MCP/cloud effect inputs accept spider webs aliases", async () => {
  const userId = "web-alias-user";
  const campaignId = "web-alias-campaign";
  const store = new MemoryCloudBlobStore();
  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Alias Web Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  const created = await createCloudScene({ store, userId, campaignId, name: "Webbed Hall" });
  const vertices = [{ x: 4, y: 3 }, { x: 8, y: 3 }, { x: 8, y: 7 }, { x: 4, y: 7 }];
  for (const kind of ["spider-web", "spiderweb", "spiderWeb", "web", "webs", "cobweb", "webbing"] as const) {
    const added = await addCloudSceneEffect({
      store,
      userId,
      sceneKey: created.sceneKey,
      effect: { kind, name: `Web ${kind}`, vertices },
    });
    assert.equal(added.effect.kind, "spider-webs");
    assert.equal(added.effect.coverage, 0.72);
    assert.equal(added.effect.speed, 0.22);
    assert.equal(added.effect.scale, 2.6);
    assert.equal(added.effect.turbulence, 0.42);
    await removeCloudSceneEffect({ store, userId, sceneKey: created.sceneKey, effectId: added.effect.id });
  }
});
