import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";

import {
  campaignAssetKey,
  campaignAssetPath,
  CLOUD_MANIFEST_SCHEMA,
  mcpUploadPath,
  type CloudCampaignManifest,
} from "../src/cloud/contracts";
import {
  getUserCloudCampaignManifest,
  getUserCloudScene,
  putUserCloudScene,
  saveUserCloudCampaignManifest,
} from "../src/cloud/server/campaigns";
import {
  addCloudSceneAsset,
  addCloudSceneAssetFromLibrary,
  createCloudScene,
  getCloudSceneState,
  listCloudCampaignAssets,
  resolveToolImage,
} from "../src/cloud/server/scene-editing";
import {
  applyCloudSceneOperations,
  moveCloudSceneLayer,
  removeCloudSceneWall,
  SceneOperationError,
  updateCloudSceneFogPolygon,
  updateCloudSceneLayer,
  updateCloudSceneLight,
  updateCloudSceneWall,
} from "../src/cloud/server/scene-overlays";
import { completeCloudSceneAssetUpload } from "../src/cloud/server/scene-upload";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import type { CloudBlobStore } from "../src/cloud/server/blob-store";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const USER_ID = "batch-user";
const CAMPAIGN_ID = "batch-campaign";

async function seedCampaign(): Promise<MemoryCloudBlobStore> {
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: CAMPAIGN_ID, name: "Batch Campaign" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID, manifest);
  return store;
}

async function png(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 40, g: 90, b: 140, alpha: 1 } },
  }).png().toBuffer();
}

async function seedSceneWithAsset() {
  const store = await seedCampaign();
  const scene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Batch Scene" });
  const image = await resolveToolImage({ imageBase64: (await png()).toString("base64"), mediaType: "image/png" });
  const added = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    image,
    name: "Existing Map",
  });
  return { store, sceneKey: scene.sceneKey, assetId: added.assetId, version: added.scene.version };
}

test("named geometry exposes stable ids/names and updates/removes by id", async () => {
  const { store, sceneKey, version } = await seedSceneWithAsset();
  const result = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    expectedVersion: version,
    operations: [
      {
        op: "add_fog_polygon",
        collection: "fog",
        id: "fog-throne",
        name: "Throne Room Fog",
        vertices: [{ x: 2, y: 2 }, { x: 9, y: 2 }, { x: 9, y: 8 }, { x: 2, y: 8 }],
      },
      {
        op: "add_wall",
        id: "wall-north",
        name: "North Wall",
        vertices: [{ x: 10, y: 2 }, { x: 18, y: 2 }],
      },
      {
        op: "add_light",
        id: "light-brazier",
        name: "Brazier",
        position: { x: 12, y: 5 },
        brightLightDistance: 3,
        dimLightDistance: 6,
      },
    ],
  });
  assert.equal(result.ok, true);
  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  const fog = state.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  assert.equal(fog.fogPolygons[0]?.id, "fog-throne");
  assert.equal(fog.fogPolygons[0]?.name, "Throne Room Fog");
  assert.equal(fog.walls[0]?.id, "wall-north");
  assert.equal(fog.walls[0]?.name, "North Wall");
  assert.equal(fog.lights[0]?.id, "light-brazier");
  assert.equal(fog.lights[0]?.name, "Brazier");

  const renamedWall = await updateCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    wallId: "wall-north",
    name: "North Vault Wall",
  });
  assert.equal(renamedWall.wall.name, "North Vault Wall");
  const renamedLight = await updateCloudSceneLight({
    store,
    userId: USER_ID,
    sceneKey,
    lightId: "light-brazier",
    name: "Great Brazier",
    brightLightDistance: 4,
  });
  assert.equal(renamedLight.light.name, "Great Brazier");
  assert.equal(renamedLight.light.brightLightDistance, 4);
  const renamedFog = await updateCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "fog",
    polygonId: "fog-throne",
    name: "Throne Concealment",
  });
  assert.equal(renamedFog.polygon.name, "Throne Concealment");

  const removed = await removeCloudSceneWall({ store, userId: USER_ID, sceneKey, wallId: "wall-north" });
  assert.equal(removed.removedIndex, 0);
  const after = await getCloudSceneState(store, USER_ID, sceneKey);
  const fogAfter = after.layers.find((layer) => layer.type === "fog");
  assert.ok(fogAfter && fogAfter.type === "fog");
  assert.equal(fogAfter.walls.length, 0);
});

test("effect layers default beneath fog and layers can be renamed, hidden, and reordered", async () => {
  const store = await seedCampaign();
  const scene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Layer Scene" });
  const withEffect = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    operations: [{
      op: "add_effect",
      kind: "cloud",
      vertices: [{ x: 1, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 6 }, { x: 1, y: 6 }],
      name: "Room Smoke",
    }],
  });
  assert.equal(withEffect.ok, true);
  let state = await getCloudSceneState(store, USER_ID, scene.sceneKey);
  const effectsLayer = state.layers.find((layer) => layer.type === "effects");
  const fogLayer = state.layers.find((layer) => layer.type === "fog");
  assert.ok(effectsLayer && effectsLayer.type === "effects");
  assert.ok(fogLayer && fogLayer.type === "fog");
  // get_scene is topmost-first; effects layer index below fog means effects render before fog
  // and are occluded by fog.
  assert.ok(effectsLayer.index < fogLayer.index);
  assert.equal(fogLayer.index, state.layers.find((layer) => layer.type === "fog")?.index);

  const movedTop = await moveCloudSceneLayer({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    layerId: effectsLayer.id,
    position: "top",
  });
  assert.equal(movedTop.visualOrder[0], effectsLayer.id);
  state = movedTop.scene;
  assert.equal(state.layers[0]?.id, effectsLayer.id);

  const movedBelowFog = await moveCloudSceneLayer({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    layerId: effectsLayer.id,
    position: "below",
    relativeLayerId: fogLayer.id,
  });
  const fogIndexAfterMove = movedBelowFog.scene.layers.find((layer) => layer.id === fogLayer.id)?.index;
  assert.ok(fogIndexAfterMove !== undefined && movedBelowFog.layerIndex < fogIndexAfterMove);
  const updated = await updateCloudSceneLayer({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    layerId: effectsLayer.id,
    name: "Atmosphere",
    visible: false,
  });
  const renamedLayer = updated.scene.layers.find((layer) => layer.type === "effects");
  assert.ok(renamedLayer && renamedLayer.type === "effects");
  assert.equal(renamedLayer.name, "Atmosphere");
  assert.equal(renamedLayer.visible, false);
  await assert.rejects(
    () => moveCloudSceneLayer({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      layerId: effectsLayer.id,
      position: "above",
    }),
    /relativeLayerId/
  );
});

test("apply_scene_operations supports dry-run, optimistic concurrency, atomic rollback, and idempotency", async () => {
  const { store, sceneKey, assetId, version } = await seedSceneWithAsset();
  const operations = [
    {
      op: "add_fog_polygon" as const,
      collection: "clear" as const,
      vertices: [{ x: 3, y: 3 }, { x: 7, y: 3 }, { x: 7, y: 7 }, { x: 3, y: 7 }],
    },
    {
      op: "add_wall" as const,
      vertices: [{ x: 8, y: 1 }, { x: 14, y: 1 }, { x: 14, y: 8 }],
    },
    {
      op: "add_light" as const,
      position: { x: 10, y: 5 },
    },
    {
      op: "add_effect" as const,
      kind: "embers" as const,
      vertices: [{ x: 9, y: 2 }, { x: 13, y: 2 }, { x: 13, y: 6 }, { x: 9, y: 6 }],
    },
    {
      op: "update_scene_asset" as const,
      assetId,
      visible: false,
      width: 12,
    },
    {
      op: "move_layer" as const,
      layerId: "does-not-exist",
      position: "top" as const,
    },
  ];
  const dry = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    expectedVersion: version,
    dryRun: true,
    includeScene: true,
    operations: operations.slice(0, 5),
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal((dry.results as unknown[]).length, 5);
  assert.equal((await getCloudSceneState(store, USER_ID, sceneKey)).version, version);
  assert.equal(typeof dry.scene, "object");

  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      expectedVersion: version + 99,
      operations: operations.slice(0, 2),
    }),
    /version conflict/
  );

  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      expectedVersion: version,
      operations,
    }),
    (error: unknown) => {
      assert.ok(error instanceof SceneOperationError);
      assert.equal(error.index, 5);
      assert.equal((error.operationResults as unknown[]).length, 5);
      return true;
    }
  );
  const afterFailure = await getCloudSceneState(store, USER_ID, sceneKey);
  assert.equal(afterFailure.version, version);
  const fogAfterFailure = afterFailure.layers.find((layer) => layer.type === "fog");
  assert.ok(fogAfterFailure && fogAfterFailure.type === "fog");
  assert.equal(fogAfterFailure.fogClearPolygons.length, 0);
  assert.equal(fogAfterFailure.walls.length, 0);
  assert.equal(fogAfterFailure.lights.length, 0);

  const applied = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    expectedVersion: version,
    includeScene: true,
    idempotencyKey: "batch-1",
    operations: operations.slice(0, 5),
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.dryRun, false);
  assert.equal(applied.previousVersion, version);
  const finalVersion = version + 5;
  assert.equal(applied.version, finalVersion);
  assert.equal((applied.results as unknown[]).length, 5);
  assert.equal(applied.idempotencyKey, "batch-1");
  assert.equal((applied.scene as { version: number }).version, finalVersion);
  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  assert.equal(state.version, finalVersion);
  assert.equal(state.assets.find((asset) => asset.id === assetId)?.visible, false);
  const fog = state.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  assert.equal(fog.fogClearPolygons.length, 1);
  assert.equal(fog.walls.length, 1);
  assert.equal(fog.lights.length, 1);

  const replay = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    idempotencyKey: "batch-1",
    includeScene: true,
    operations: operations.slice(0, 1),
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.version, finalVersion);
  assert.equal((replay.results as unknown[]).length, 5);
  assert.equal((await getCloudSceneState(store, USER_ID, sceneKey)).version, finalVersion);
});

test("saving a scene from an older client without geometry metadata preserves stored ids and names", async () => {
  const store = await seedCampaign();
  const scene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Legacy Client Scene" });
  await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    operations: [
      { op: "add_wall", id: "wall-legacy", name: "Legacy Wall", vertices: [{ x: 1, y: 1 }, { x: 5, y: 1 }] },
      { op: "add_light", id: "light-legacy", name: "Legacy Light", position: { x: 3, y: 3 } },
    ],
  });
  const storedBytes = await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, scene.sceneKey);
  assert.ok(storedBytes);
  const current = decodeV1Scene(storedBytes);
  const stripped = {
    ...current,
    version: current.version + 1,
    layers: current.layers.map((layer) => layer.fogLayer ? {
      fogLayer: {
        ...layer.fogLayer,
        obstructionPolygons: layer.fogLayer.obstructionPolygons.map((polygon) => ({
          type: polygon.type,
          verticies: polygon.verticies,
          visibleOnTable: polygon.visibleOnTable,
        })),
        lightSources: layer.fogLayer.lightSources.map((light) => ({
          position: light.position,
          brightLightDistance: light.brightLightDistance,
          dimLightDistance: light.dimLightDistance,
          color: light.color,
        })),
      },
    } : layer),
  };
  await putUserCloudScene(store, USER_ID, CAMPAIGN_ID, scene.sceneKey, encodeV1Scene(stripped));
  const screenshot = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, scene.sceneKey))!);
  const fog = screenshot.layers.find((layer) => layer.fogLayer)?.fogLayer;
  assert.equal(screenshot.version, current.version + 1);
  assert.equal(fog?.obstructionPolygons[0]?.id, "wall-legacy");
  assert.equal(fog?.obstructionPolygons[0]?.name, "Legacy Wall");
  assert.equal(fog?.lightSources[0]?.id, "light-legacy");
  assert.equal(fog?.lightSources[0]?.name, "Legacy Light");
});

test("campaign asset library supports listing, reuse across scenes, and finalized direct uploads", async () => {
  const store = await seedCampaign();
  const sceneA = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Library A" });
  const sceneB = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Library B" });
  const sceneC = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Upload C" });
  const imageBytes = await png(120, 90);
  const image = await resolveToolImage({ imageBase64: imageBytes.toString("base64"), mediaType: "image/png" });
  const added = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: sceneA.sceneKey,
    image,
    name: "Courtyard Battlemap",
  });

  const listed = await listCloudCampaignAssets({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, query: "courtyard" });
  assert.equal(listed.assets.length, 1);
  assert.equal(listed.assets[0]?.id, added.assetId);
  assert.equal(listed.assets[0]?.name, "Courtyard Battlemap");
  assert.equal(listed.assets[0]?.image, true);

  const reuse = await addCloudSceneAssetFromLibrary({
    store,
    userId: USER_ID,
    sceneKey: sceneB.sceneKey,
    reuseAssetId: added.assetId,
    x: 4,
    y: 5,
    width: 10,
  });
  assert.equal(reuse.reused, true);
  assert.equal(reuse.assetId, added.assetId);
  assert.equal(reuse.scene.assets[0]?.id, added.assetId);
  assert.equal(reuse.transform.x, 4);
  const manifest = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifest?.assets.length, 1);
  await assert.rejects(
    () => addCloudSceneAssetFromLibrary({
      store,
      userId: USER_ID,
      sceneKey: sceneB.sceneKey,
      reuseAssetId: added.assetId,
    }),
    /already in this scene/
  );

  const uploadAssetId = `${CAMPAIGN_ID}/direct-upload-asset`;
  const uploadKey = campaignAssetKey(uploadAssetId);
  const uploadBytes = await png(200, 100);
  await store.putBytes(campaignAssetPath(USER_ID, CAMPAIGN_ID, uploadKey), uploadBytes, "image/png");
  const uploadId = "test-upload-id-1234567890";
  await store.putJson(mcpUploadPath(USER_ID, uploadId), {
    userId: USER_ID,
    campaignId: CAMPAIGN_ID,
    sceneKey: sceneC.sceneKey,
    assetId: uploadAssetId,
    pathname: campaignAssetPath(USER_ID, CAMPAIGN_ID, uploadKey),
    name: "Direct Upload Map",
    mediaType: "image/png",
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + 60_000,
  });
  const completed = await completeCloudSceneAssetUpload({
    store,
    userId: USER_ID,
    uploadId,
    sceneKey: sceneC.sceneKey,
    width: 16,
  });
  assert.equal(completed.assetId, uploadAssetId);
  assert.equal(completed.scene.assets[0]?.name, "Direct Upload Map");
  assert.equal(completed.transform.width, 16);
  assert.equal(completed.transform.height, 8);
  assert.equal(await store.getJson(mcpUploadPath(USER_ID, uploadId)), null);
});

test("apply_scene_operations applies large batches in one in-memory transaction", async () => {
  const { store, sceneKey, version } = await seedSceneWithAsset();
  const counts = { getBytes: 0, getJson: 0, putBytes: 0, putJson: 0, list: 0, delete: 0 };
  const countingStore: CloudBlobStore = {
    async getBytes(pathname) {
      counts.getBytes += 1;
      return store.getBytes(pathname);
    },
    async getJson<T>(pathname: string) {
      counts.getJson += 1;
      return store.getJson<T>(pathname);
    },
    async putBytes(pathname, bytes, contentType) {
      counts.putBytes += 1;
      return store.putBytes(pathname, bytes, contentType);
    },
    async putJson(pathname, value) {
      counts.putJson += 1;
      return store.putJson(pathname, value);
    },
    async list(prefix) {
      counts.list += 1;
      return store.list(prefix);
    },
    async delete(pathnames) {
      counts.delete += 1;
      return store.delete(pathnames);
    },
  };
  const operations = Array.from({ length: 100 }, (_, index) => ({
    op: "add_wall" as const,
    vertices: [{ x: index % 10, y: 0 }, { x: (index % 10) + 1, y: 1 }],
    kind: "wall" as const,
  }));
  const result = await applyCloudSceneOperations({
    store: countingStore,
    userId: USER_ID,
    sceneKey,
    expectedVersion: version,
    operations,
  });
  assert.equal(result.ok, true);
  assert.equal(result.operationCount, 100);
  assert.equal(result.version, version + 100);
  assert.deepEqual(counts, { getBytes: 1, getJson: 2, putBytes: 1, putJson: 1, list: 0, delete: 0 });
  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  const fog = state.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  assert.equal(fog.walls.length, 100);
});

test("apply_scene_operations removes a scene asset blob when the asset library changes", async () => {
  const { store, sceneKey, assetId } = await seedSceneWithAsset();
  const result = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    operations: [{ op: "remove_scene_asset", assetId }],
  });
  assert.equal(result.ok, true);
  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  assert.equal(state.assets.length, 0);
  assert.equal(
    await store.getBytes(campaignAssetPath(USER_ID, CAMPAIGN_ID, campaignAssetKey(assetId))),
    null
  );
});
