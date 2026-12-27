import assert from "node:assert/strict";
import test from "node:test";

import "fake-indexeddb/auto";

import sharp from "sharp";

import {
  campaignAssetKey,
  campaignAssetPath,
  CLOUD_MANIFEST_SCHEMA,
  type CloudCampaignManifest,
} from "../src/cloud/contracts";
import {
  pullCampaignFromCloud,
  syncCampaignToCloud,
  type CloudCampaignTransport,
} from "../src/cloud/client/campaign-sync";
import {
  deleteUserCloudCampaign,
  getUserCloudCampaignManifest,
  getUserCloudScene,
  putUserCloudScene,
  saveUserCloudCampaignManifest,
} from "../src/cloud/server/campaigns";
import {
  addCloudSceneAsset,
  createCloudScene,
  getCloudSceneState,
  removeCloudSceneAsset,
  resolveToolImage,
  updateCloudSceneAssetTransform,
} from "../src/cloud/server/scene-editing";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
import { createV1Repositories } from "../src/persistence/v1/repositories";
import { createBlankV1SceneRecord } from "../src/persistence/v1/scene-lifecycle";
import { decodeV1Scene } from "../src/persistence/v1/scene-codec";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const USER_ID = "editor-user";
const CAMPAIGN_ID = "editor-campaign";

async function seedCampaign(): Promise<MemoryCloudBlobStore> {
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: CAMPAIGN_ID, name: "Goblin Caves" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  };
  await saveUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID, manifest);
  return store;
}

async function pngImage(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 96, g: 140, b: 70, alpha: 1 },
    },
  }).png().toBuffer();
}

test("MCP scene tools create scenes, add placed images, and update transforms", async () => {
  const store = await seedCampaign();
  const created = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Goblin Ambush" });
  assert.equal(created.campaignName, "Goblin Caves");
  assert.equal(created.sceneName, "Goblin Ambush");
  assert.equal(created.version, 0);
  assert.equal(created.sceneKey, `${CAMPAIGN_ID}/${created.sceneKey.split("/")[1]}`);
  assert.ok(created.layers.some((layer) => layer.type === "assets"));
  const assetLayer = created.layers.find((layer) => layer.type === "assets")!;
  assert.deepEqual(assetLayer.assetIds, []);

  const manifestAfterCreate = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifestAfterCreate?.scenes.length, 1);
  assert.equal(manifestAfterCreate?.scenes[0]?.key, created.sceneKey);
  assert.equal(manifestAfterCreate?.scenes[0]?.version, 0);

  const imageBytes = await pngImage(128, 64);
  const image = await resolveToolImage({
    imageBase64: `data:image/png;base64,${imageBytes.toString("base64")}`,
  });
  assert.equal(image.contentType, "image/png");
  assert.equal(image.width, 128);
  assert.equal(image.height, 64);

  const added = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: created.sceneKey,
    image,
    name: "Mossy Clearing",
    layerId: assetLayer.id,
  });
  assert.equal(added.layerId, assetLayer.id);
  assert.equal(added.scene.version, 1);
  assert.equal(added.scene.assets.length, 1);
  assert.equal(added.scene.assets[0]?.name, "Mossy Clearing");
  assert.equal(added.scene.assets[0]?.intrinsicSize?.width, 128);
  assert.equal(added.scene.assets[0]?.intrinsicSize?.height, 64);
  assert.ok(Math.abs(added.transform.width / added.transform.height - 2) < 0.0001);

  const bounds = getTableBounds({ originGrid: { x: 0, y: 0 }, scale: 1, displayGrid: true }, DEFAULT_DISPLAY);
  assert.ok(Math.abs((added.transform.x + added.transform.width / 2) - (bounds.left + bounds.width / 2)) < 0.01);
  assert.ok(Math.abs((added.transform.y + added.transform.height / 2) - (bounds.top + bounds.height / 2)) < 0.01);

  const manifestAfterAdd = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifestAfterAdd?.scenes[0]?.version, 1);
  assert.deepEqual(manifestAfterAdd?.assets[0], {
    id: added.assetId,
    key: campaignAssetKey(added.assetId),
    contentType: "image/png",
    size: imageBytes.byteLength,
    name: "Mossy Clearing",
  });
  const storedAsset = await store.getBytes(`fantassist/users/${USER_ID}/campaigns/${CAMPAIGN_ID}/assets/${campaignAssetKey(added.assetId)}`);
  assert.deepEqual(storedAsset?.bytes, new Uint8Array(imageBytes));

  const updated = await updateCloudSceneAssetTransform({
    store,
    userId: USER_ID,
    sceneKey: created.sceneKey,
    assetId: added.assetId,
    x: 4.5,
    y: 2.25,
    rotation: 45,
  });
  assert.equal(updated.scene.version, 2);
  assert.deepEqual(updated.transform, {
    x: 4.5,
    y: 2.25,
    width: added.transform.width,
    height: added.transform.height,
    rotation: 45,
  });
  assert.deepEqual(updated.scene.assets[0]?.transform, updated.transform);

  const sceneBytes = await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, created.sceneKey);
  assert.ok(sceneBytes);
  const decoded = decodeV1Scene(sceneBytes);
  assert.equal(decoded.version, 2);
  assert.equal(decoded.layers.find((layer) => layer.assetLayer)?.assetLayer?.assets[added.assetId]?.transform?.rotation, 45);

  const state = await getCloudSceneState(store, USER_ID, created.sceneKey);
  assert.equal(state.version, 2);
  assert.equal(state.assets[0]?.name, "Mossy Clearing");
  assert.deepEqual(state.assets[0]?.transform, updated.transform);
});

test("browser sync keeps MCP-created scenes and uploaded map assets instead of deleting them", async () => {
  const store = await seedCampaign();
  const repositories = createV1Repositories();
  const transport: CloudCampaignTransport = {
    fetchManifest: (campaignId) => getUserCloudCampaignManifest(store, USER_ID, campaignId),
    putScene: (campaignId, sceneKey, bytes) => putUserCloudScene(store, USER_ID, campaignId, sceneKey, bytes),
    putManifest: async (campaignId, manifest, options) => {
      await saveUserCloudCampaignManifest(store, USER_ID, campaignId, manifest, options);
    },
    deleteCampaign: (campaignId) => deleteUserCloudCampaign(store, USER_ID, campaignId),
    uploadAsset: async (campaignId, assetId, file) => {
      await store.putBytes(
        campaignAssetPath(USER_ID, campaignId, campaignAssetKey(assetId)),
        new Uint8Array(await file.arrayBuffer()),
        file.type || "application/octet-stream"
      );
    },
    fetchScene: async (campaignId, sceneKey) => {
      const bytes = await getUserCloudScene(store, USER_ID, campaignId, sceneKey);
      if (!bytes) throw new Error("Scene is not stored in the cloud");
      return bytes;
    },
    fetchAsset: async (campaignId, assetKey) => {
      const blob = await store.getBytes(campaignAssetPath(USER_ID, campaignId, assetKey));
      if (!blob) throw new Error("Asset is not stored in the cloud");
      return blob;
    },
  };

  const campaign = { id: CAMPAIGN_ID, name: "Goblin Caves" };
  await repositories.putCampaign(campaign);
  const localRecord = createBlankV1SceneRecord(CAMPAIGN_ID, "Existing Scene");
  await repositories.createScene(localRecord);
  const initial = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: [],
    knownAssetIds: [],
  });
  assert.deepEqual(initial.manifest.scenes.map((scene) => scene.key), [localRecord.key]);

  // MCP creates a scene and uploads a map while the browser still has its old baseline.
  const mcpScene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "The Obsidian Spire" });
  const mapBytes = await pngImage(512, 256);
  const mapImage = await resolveToolImage({ imageBase64: mapBytes.toString("base64"), mediaType: "image/png" });
  const mcpAsset = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: mcpScene.sceneKey,
    image: mapImage,
    name: "Obsidian Gate Map",
  });

  const reconciled = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: initial.manifest.scenes.map((scene) => scene.key),
    knownAssetIds: initial.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(reconciled.pulledRemoteChanges, true);
  assert.deepEqual(
    reconciled.manifest.scenes.map((scene) => scene.name).sort(),
    ["Existing Scene", "The Obsidian Spire"]
  );
  assert.deepEqual(reconciled.manifest.assets.map((asset) => asset.id), [mcpAsset.assetId]);
  const manifest = await getUserCloudCampaignManifest(store, USER_ID, CAMPAIGN_ID);
  assert.equal(manifest?.scenes.some((scene) => scene.key === mcpScene.sceneKey), true);
  assert.equal(manifest?.assets.some((asset) => asset.id === mcpAsset.assetId), true);
  assert.ok(await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, mcpScene.sceneKey));
  assert.equal((await repositories.loadScene(mcpScene.sceneKey))?.scene.name, "The Obsidian Spire");
  const localAsset = await repositories.getAsset(mcpAsset.assetId);
  assert.equal(localAsset?.name, "Obsidian Gate Map.png");

  // A clean pull still sees the same scene and map.
  const pull = await pullCampaignFromCloud({ repositories, campaignId: CAMPAIGN_ID, transport });
  assert.equal(pull.scenesUpdated, 0);
  assert.equal((await repositories.loadScene(mcpScene.sceneKey))?.scene.version, mcpAsset.scene.version);

  // Hiding and then removing an asset through MCP must win over stale browser sync state.
  const hidden = await updateCloudSceneAssetTransform({
    store,
    userId: USER_ID,
    sceneKey: mcpScene.sceneKey,
    assetId: mcpAsset.assetId,
    visible: false,
  });
  const hiddenSync = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: reconciled.manifest.scenes.map((scene) => scene.key),
    knownAssetIds: reconciled.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(hiddenSync.pulledRemoteChanges, true);
  assert.equal(
    hiddenSync.manifest.scenes.find((scene) => scene.key === mcpScene.sceneKey)?.assetVisibility?.[mcpAsset.assetId],
    false
  );
  assert.deepEqual(await repositories.getSceneMetadata(mcpScene.sceneKey), {
    assetVisibility: { [mcpAsset.assetId]: false },
  });
  assert.equal(
    (await getCloudSceneState(store, USER_ID, mcpScene.sceneKey)).assets.find((asset) => asset.id === mcpAsset.assetId)?.visible,
    false
  );
  assert.equal(hidden.scene.version, 2);

  const removed = await removeCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: mcpScene.sceneKey,
    assetId: mcpAsset.assetId,
  });
  assert.equal(removed.removedAssetId, mcpAsset.assetId);
  assert.equal(removed.scene.assets.length, 0);
  const removedSync = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: hiddenSync.manifest.scenes.map((scene) => scene.key),
    knownAssetIds: hiddenSync.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(removedSync.pulledRemoteChanges, true);
  assert.deepEqual(removedSync.manifest.assets, []);
  const localSceneAfterRemove = await repositories.loadScene(mcpScene.sceneKey);
  assert.ok(localSceneAfterRemove);
  assert.deepEqual(
    Object.keys(localSceneAfterRemove.scene.layers.find((layer) => layer.assetLayer)?.assetLayer?.assets ?? {}),
    []
  );
  assert.equal(await store.getBytes(campaignAssetPath(USER_ID, CAMPAIGN_ID, campaignAssetKey(mcpAsset.assetId))), null);
});

test("scene asset output is ordered topmost-first to match the editor sidebar", async () => {
  const store = await seedCampaign();
  const scene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Stacking Scene" });
  const layerId = scene.layers.find((layer) => layer.type === "assets")!.id;
  const bottomImage = await resolveToolImage({ imageBase64: (await pngImage(64, 64)).toString("base64"), mediaType: "image/png" });
  const topImage = await resolveToolImage({ imageBase64: (await pngImage(32, 32)).toString("base64"), mediaType: "image/png" });
  const bottom = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    image: bottomImage,
    name: "Bottom Map",
    layerId,
  });
  const top = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    image: topImage,
    name: "Top Token",
    layerId,
  });
  const state = await getCloudSceneState(store, USER_ID, scene.sceneKey);
  assert.deepEqual(state.assets.map((asset) => asset.name), ["Top Token", "Bottom Map"]);
  assert.deepEqual(state.assets.map((asset) => asset.id), [top.assetId, bottom.assetId]);
  const assetLayer = state.layers.find((layer) => layer.type === "assets");
  assert.ok(assetLayer && assetLayer.type === "assets");
  assert.deepEqual(assetLayer.assetIds, [top.assetId, bottom.assetId]);
  const refreshed = await updateCloudSceneAssetTransform({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    assetId: bottom.assetId,
    visible: false,
  });
  assert.equal(refreshed.visible, false);
  assert.equal(refreshed.scene.assets.find((asset) => asset.id === bottom.assetId)?.visible, false);
  assert.equal(refreshed.scene.assets.find((asset) => asset.id === top.assetId)?.visible, true);
  const resizedAndShown = await updateCloudSceneAssetTransform({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    assetId: bottom.assetId,
    x: 3,
    width: 5,
    visible: true,
  });
  assert.equal(resizedAndShown.visible, true);
  assert.equal(resizedAndShown.transform?.x, 3);
  assert.equal(resizedAndShown.transform?.width, 5);
  assert.equal(resizedAndShown.scene.assets.find((asset) => asset.id === bottom.assetId)?.visible, true);
  await assert.rejects(
    () => updateCloudSceneAssetTransform({ store, userId: USER_ID, sceneKey: scene.sceneKey, assetId: "missing", visible: false }),
    /Unknown asset/
  );
  await assert.rejects(
    () => removeCloudSceneAsset({ store, userId: USER_ID, sceneKey: scene.sceneKey, assetId: "missing" }),
    /Unknown asset/
  );
});

test("MCP scene asset placement validates images, layers, and transforms", async () => {
  const store = await seedCampaign();
  const scene = await createCloudScene({ store, userId: USER_ID, campaignId: CAMPAIGN_ID, name: "Token Test" });

  await assert.rejects(
    () => resolveToolImage({}),
    /exactly one of imageBase64 or imageUrl/
  );
  await assert.rejects(
    () => resolveToolImage({ imageBase64: "aGVsbG8=" }),
    /not a readable image/
  );
  await assert.rejects(
    () => resolveToolImage({ imageUrl: "http://127.0.0.1/image.png" }),
    /https/
  );
  await assert.rejects(
    () => resolveToolImage({ imageUrl: "https://127.0.0.1/image.png" }),
    /public host/
  );

  const image = await resolveToolImage({
    imageBase64: (await pngImage(100, 100)).toString("base64"),
    mediaType: "image/png",
  });
  await assert.rejects(
    () => addCloudSceneAsset({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      image,
      layerId: "missing-layer",
    }),
    /Unknown asset layer/
  );
  await assert.rejects(
    () => addCloudSceneAsset({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      image,
      width: 0,
    }),
    /positive/
  );

  const added = await addCloudSceneAsset({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    image,
    name: "Dragon Token",
    x: 10,
    y: 5,
    height: 2,
    rotation: 90,
  });
  assert.deepEqual(added.transform, { x: 10, y: 5, width: 2, height: 2, rotation: 90 });

  await assert.rejects(
    () => updateCloudSceneAssetTransform({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      assetId: added.assetId,
    }),
    /Provide at least one/
  );
  await assert.rejects(
    () => updateCloudSceneAssetTransform({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      assetId: added.assetId,
      width: -1,
    }),
    /positive/
  );
  await assert.rejects(
    () => updateCloudSceneAssetTransform({
      store,
      userId: USER_ID,
      sceneKey: scene.sceneKey,
      assetId: "missing-asset",
      x: 1,
    }),
    /Unknown asset/
  );

  const resized = await updateCloudSceneAssetTransform({
    store,
    userId: USER_ID,
    sceneKey: scene.sceneKey,
    assetId: added.assetId,
    width: 3,
    height: 1.5,
  });
  assert.deepEqual(resized.transform, { x: 10, y: 5, width: 3, height: 1.5, rotation: 90 });
  assert.equal(resized.scene.version, 2);
});
