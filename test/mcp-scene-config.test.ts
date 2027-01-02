import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import {
  getUserCloudCampaignManifest,
  getUserCloudScene,
  saveUserCloudCampaignManifest,
} from "../src/cloud/server/campaigns";
import {
  createCloudScene,
  deleteCloudScene,
  duplicateCloudScene,
  getCloudSceneState,
} from "../src/cloud/server/scene-editing";
import { applyCloudSceneOperations } from "../src/cloud/server/scene-overlays";
import { decodeV1Scene } from "../src/persistence/v1/scene-codec";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const USER_ID = "config-user";
const CAMPAIGN_ID = "config-campaign";

async function seedScene(): Promise<{ store: MemoryCloudBlobStore; sceneKey: string; fogLayerId: string }> {
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: CAMPAIGN_ID, name: "Config Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID, manifest);
  const created = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Overlay Scene" });
  const fogLayer = created.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  return { store, sceneKey: created.sceneKey, fogLayerId: fogLayer.id };
}

test("MCP update_scene_config renames scenes and persists table grid framing", async () => {
  const { store, sceneKey } = await seedScene();
  const result = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [{
      op: "update_scene_config",
      name: "Renamed Vault",
      displayGrid: false,
      gridOffset: { x: -2.5, y: 3 },
      gridScale: 2,
    }],
  });
  const state = result.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  assert.equal(state.sceneName, "Renamed Vault");
  assert.equal((result.results as readonly { name?: string }[])[0]?.name, "Renamed Vault");
  assert.deepEqual(state.table.offset, { x: -2.5, y: 3 });
  assert.equal(state.table.scale, 2);
  assert.equal(state.table.displayGrid, false);
  assert.equal(state.table.rotation, 0);
  assert.ok(state.table.bounds.width > 0);
  const persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  assert.equal(persisted.name, "Renamed Vault");
  assert.deepEqual(persisted.table, {
    displayGrid: false,
    offset: { x: -2.5, y: 3 },
    rotation: 0,
    scale: 2,
  });
  const manifest = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifest?.scenes[0]?.name, "Renamed Vault");

  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_scene_config" }],
    }),
    /Provide at least one/
  );
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_scene_config", gridScale: 25 }],
    }),
    /gridScale must be between 0.1 and 10/
  );
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_scene_config", gridOffset: { x: Number.NaN, y: 0 } }],
    }),
    /finite numbers/
  );
});

test("MCP add_layer creates empty typed layers at requested stack positions", async () => {
  const { store, sceneKey, fogLayerId } = await seedScene();
  const assemblies = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [
      { op: "add_layer", type: "assets" },
      { op: "add_layer", type: "markers", name: "Party" },
      { op: "add_layer", type: "effects", position: "below", relativeLayerId: fogLayerId },
    ],
  });
  const state = assemblies.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  const types = state.layers.map((layer) => layer.type);
  assert.deepEqual(types, ["markers", "assets", "fog", "effects", "assets"]);
  const markers = state.layers.find((layer) => layer.type === "markers");
  assert.ok(markers && markers.type === "markers");
  assert.equal(markers.name, "Party");
  assert.equal(markers.visible, true);
  assert.deepEqual(markers.markers, []);
  const effects = state.layers.find((layer) => layer.type === "effects");
  assert.ok(effects && effects.type === "effects");
  assert.equal(effects.name, "Effects 1");
  const assetLayers = state.layers.filter((layer) => layer.type === "assets");
  assert.deepEqual(assetLayers.map((layer) => layer.name), ["Assets 2", "Assets"]);
  const results = assemblies.results as readonly { layerId: string; layerIndex: number; visualOrder: string[] }[];
  assert.ok(results.every((entry) => typeof entry.layerId === "string" && Array.isArray(entry.visualOrder)));
  assert.equal(results[2]?.visualOrder.length, 5);

  const persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  assert.equal(persisted.layers.length, 5);
  const markerLayer = persisted.layers.find((layer) => layer.markerLayer)?.markerLayer;
  assert.equal(markerLayer?.name, "Party");
  assert.equal(markerLayer?.type, 4);
  const effectLayer = persisted.layers.find((layer) => layer.effectsLayer)?.effectsLayer;
  assert.equal(effectLayer?.type, 3);
  assert.deepEqual(effectLayer?.effects, []);

  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "add_layer", type: "effects", position: "above" }],
    }),
    /relativeLayerId is required/
  );
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "add_layer", type: "effects", position: "below", relativeLayerId: "missing" }],
    }),
    /Unknown layer 'missing'/
  );
});

test("MCP duplicate_scene clones contents and delete_scene removes the scene blob and manifest entry", async () => {
  const { store, sceneKey } = await seedScene();
  await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    operations: [
      { op: "add_marker", id: "marker-a", name: "Aria", position: { x: 5, y: 5 } },
      { op: "add_wall", id: "door-1", kind: "door", open: true, vertices: [{ x: 2, y: 2 }, { x: 4, y: 2 }] },
    ],
  });
  const first = await duplicateCloudScene({ store, userId: USER_ID, sceneKey });
  assert.notEqual(first.sceneKey, sceneKey);
  assert.equal(first.sceneName, "Overlay Scene Copy");
  assert.equal(first.version, 0);
  const firstLayer = first.layers.find((layer) => layer.type === "markers");
  assert.ok(firstLayer && firstLayer.type === "markers");
  assert.equal(firstLayer.markers[0]?.name, "Aria");
  const firstSource = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, first.sceneKey))!);
  const firstWall = firstSource.layers.find((layer) => layer.fogLayer)?.fogLayer?.obstructionPolygons[0];
  assert.equal(firstWall?.obstructionKind, 1);
  assert.equal(firstWall?.open, true);

  const secondDefault = await duplicateCloudScene({ store, userId: USER_ID, sceneKey });
  assert.equal(secondDefault.sceneName, "Overlay Scene Copy 2");
  const named = await duplicateCloudScene({ store, userId: USER_ID, sceneKey, name: "Mirror Vault" });
  assert.equal(named.sceneName, "Mirror Vault");

  let manifest = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifest?.scenes.length, 4);
  const deleted = await deleteCloudScene({ store, userId: USER_ID, sceneKey: first.sceneKey });
  assert.deepEqual(deleted, {
    deleted: true,
    sceneKey: first.sceneKey,
    campaignId: CAMPAIGN_ID,
    sceneName: "Overlay Scene Copy",
  });
  assert.equal(await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, first.sceneKey), null);
  manifest = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifest?.scenes.length, 3);
  assert.equal(manifest?.scenes.some((scene) => scene.key === first.sceneKey), false);

  await assert.rejects(
    () => duplicateCloudScene({ store, userId: USER_ID, sceneKey: "config-campaign/missing" }),
    /This scene is not stored in the cloud/
  );
  await assert.rejects(
    () => deleteCloudScene({ store, userId: USER_ID, sceneKey: "config-campaign/missing" }),
    /This scene is not stored in the cloud/
  );
});
