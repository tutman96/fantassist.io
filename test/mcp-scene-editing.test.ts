import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";

import { campaignAssetKey, CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { getUserCloudCampaignManifest, getUserCloudScene, saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import {
  addCloudSceneAsset,
  createCloudScene,
  getCloudSceneState,
  resolveToolImage,
  updateCloudSceneAssetTransform,
} from "../src/cloud/server/scene-editing";
import { DEFAULT_DISPLAY, getTableBounds } from "../src/engine/table-camera";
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
