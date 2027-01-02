import assert from "node:assert/strict";
import test from "node:test";

import "fake-indexeddb/auto";

import {
  CLOUD_MANIFEST_SCHEMA,
  campaignAssetKey,
  campaignAssetPath,
  campaignManifestPath,
  decodeBase64UrlToBytes,
  encodeBase64UrlText,
  parseCloudCampaignManifest,
  sceneIdFromKey,
  type CloudCampaignManifest,
} from "../src/cloud/contracts";
import {
  deleteCampaignFromCloud,
  pullCampaignFromCloud,
  pullSceneFromCloud,
  syncCampaignToCloud,
  type CloudCampaignTransport,
} from "../src/cloud/client/campaign-sync";
import { createCloudSyncStateStore } from "../src/cloud/client/sync-state";
import {
  beginPasskeyLogin,
  beginPasskeyRegistration,
  createChallengeToken,
  createSessionToken,
  verifyChallengeToken,
  verifySessionToken,
} from "../src/cloud/server/auth";
import {
  CloudManifestConflictError as ServerManifestConflictError,
  deleteUserCloudCampaign,
  listUserCloudCampaigns,
  putUserCloudScene,
  saveUserCloudCampaignManifest,
} from "../src/cloud/server/campaigns";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import { createV1Repositories } from "../src/persistence/v1/repositories";
import type { V1Scene, V1SceneRecord } from "../src/persistence/v1/types";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

class MemoryTransport implements CloudCampaignTransport {
  readonly manifests = new Map<string, CloudCampaignManifest>();
  readonly scenes = new Map<string, Uint8Array>();
  readonly assets = new Map<string, { readonly bytes: Uint8Array; readonly contentType: string }>();
  readonly uploadedAssetIds: string[] = [];
  scenePuts = 0;
  manifestPuts = 0;

  async fetchManifest(campaignId: string): Promise<CloudCampaignManifest | null> {
    return structuredClone(this.manifests.get(campaignId) ?? null);
  }

  async putScene(campaignId: string, sceneKey: string, bytes: Uint8Array): Promise<void> {
    this.scenePuts += 1;
    this.scenes.set(`${campaignId}/${sceneKey}`, Uint8Array.from(bytes));
  }

  async putManifest(campaignId: string, manifest: CloudCampaignManifest): Promise<void> {
    this.manifestPuts += 1;
    this.manifests.set(campaignId, structuredClone(manifest));
    const keepScenes = new Set(manifest.scenes.map((scene) => `${campaignId}/${scene.key}`));
    for (const key of [...this.scenes.keys()]) {
      if (key.startsWith(`${campaignId}/`) && !keepScenes.has(key)) this.scenes.delete(key);
    }
    const keepAssets = new Set(manifest.assets.map((asset) => `${campaignId}/${asset.key}`));
    for (const key of [...this.assets.keys()]) {
      if (key.startsWith(`${campaignId}/`) && !keepAssets.has(key)) this.assets.delete(key);
    }
  }

  async deleteCampaign(campaignId: string): Promise<void> {
    this.manifests.delete(campaignId);
    for (const key of [...this.scenes.keys()]) if (key.startsWith(`${campaignId}/`)) this.scenes.delete(key);
    for (const key of [...this.assets.keys()]) if (key.startsWith(`${campaignId}/`)) this.assets.delete(key);
  }

  async uploadAsset(campaignId: string, assetId: string, file: File): Promise<void> {
    this.uploadedAssetIds.push(assetId);
    const key = campaignAssetKey(assetId);
    this.assets.set(`${campaignId}/${key}`, {
      bytes: new Uint8Array(await file.arrayBuffer()),
      contentType: file.type || "application/octet-stream",
    });
  }

  async fetchScene(campaignId: string, sceneKey: string): Promise<Uint8Array> {
    const bytes = this.scenes.get(`${campaignId}/${sceneKey}`);
    if (!bytes) throw new Error(`Missing scene ${sceneKey}`);
    return Uint8Array.from(bytes);
  }

  async fetchAsset(campaignId: string, assetKey: string): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }> {
    const asset = this.assets.get(`${campaignId}/${assetKey}`);
    if (!asset) throw new Error(`Missing asset ${assetKey}`);
    return { bytes: Uint8Array.from(asset.bytes), contentType: asset.contentType };
  }
}

test("cloud contracts encode identifiers and validate manifests", () => {
  const assetId = "campaign-1/image-1";
  const encoded = encodeBase64UrlText(assetId);
  assert.equal(encoded, campaignAssetKey(assetId));
  assert.deepEqual([...decodeBase64UrlToBytes(encoded)], [...new TextEncoder().encode(assetId)]);
  assert.equal(sceneIdFromKey("campaign-1", "campaign-1/scene-1"), "scene-1");
  assert.throws(() => sceneIdFromKey("campaign-1", "campaign-2/scene-1"));

  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: "campaign-1", name: "Ashen Reach" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [{ key: "campaign-1/scene-1", name: "Gate", version: 3, size: 42 }],
    assets: [{ id: assetId, key: encoded, contentType: "image/png", size: 12 }],
  };
  const parsed = parseCloudCampaignManifest(manifest, "campaign-1");
  assert.deepEqual(parsed, manifest);
  assert.throws(() => parseCloudCampaignManifest({ ...manifest, schema: 2 }, "campaign-1"));
  assert.throws(() => parseCloudCampaignManifest({
    ...manifest,
    assets: [{ ...manifest.assets[0]!, key: "bad-key" }],
  }, "campaign-1"));
  assert.equal(
    campaignManifestPath("user-1", "campaign-1"),
    "fantassist/users/user-1/campaigns/campaign-1/manifest.json"
  );
  assert.equal(
    campaignAssetPath("user-1", "campaign-1", encoded),
    `fantassist/users/user-1/campaigns/campaign-1/assets/${encoded}`
  );
});

test("passkey options request user verification to match verification requirements", async () => {
  const store = new MemoryCloudBlobStore();
  const registration = await beginPasskeyRegistration(store, { rpID: "localhost" });
  assert.equal(registration.options.authenticatorSelection?.userVerification, "required");
  assert.equal(registration.options.rp.id, "localhost");
  const login = await beginPasskeyLogin("localhost");
  assert.equal(login.userVerification, "required");
});

test("cloud auth tokens are signed, expiring, and purpose-bound", () => {
  const secret = "test-secret";
  const session = createSessionToken("user-1", secret, 1_000);
  assert.deepEqual(verifySessionToken(session, secret, 2_000), { userId: "user-1" });
  assert.equal(verifySessionToken(session, "wrong-secret", 2_000), null);
  assert.equal(verifySessionToken(`${session}x`, secret, 2_000), null);
  assert.equal(verifySessionToken(session, secret, 1_000 + 31 * 24 * 60 * 60 * 1000), null);

  const challenge = createChallengeToken({
    purpose: "login",
    challenge: "webauthn-challenge",
  }, secret, 1_000);
  assert.deepEqual(verifyChallengeToken(challenge, secret, 2_000), {
    purpose: "login",
    challenge: "webauthn-challenge",
  });
  assert.equal(verifyChallengeToken(challenge, secret, 1_000 + 6 * 60 * 1000), null);
});

test("campaign sync uploads changes, restores into local storage, and respects active scenes", async () => {
  const repositories = createV1Repositories();
  const campaignId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const sceneKey = `${campaignId}/${sceneId}`;
  const assetId = `${campaignId}/${crypto.randomUUID()}`;
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const assetFile = new File([pngBytes], "map.png", { type: "image/png" });

  await repositories.putCampaign({ id: campaignId, name: "Ashen Reach" });
  await repositories.putAsset(assetId, assetFile);
  const scene: V1Scene = {
    id: sceneKey,
    name: "The Gate",
    version: 0,
    table: { displayGrid: true, offset: { x: 0, y: 0 }, rotation: 0, scale: 1 },
    layers: [{
      assetLayer: {
        id: crypto.randomUUID(),
        name: "Assets",
        visible: true,
        type: 0,
        assets: {
          [assetId]: {
            id: assetId,
            type: 0,
            size: { width: 100, height: 100 },
            transform: { x: 0, y: 0, rotation: 0, width: 10, height: 10 },
          },
        },
      },
    }],
  };
  const record: V1SceneRecord = { key: sceneKey, campaignId, scene };
  await repositories.createScene(record);
  await repositories.putSceneMetadata(sceneKey, { assetVisibility: { [assetId]: false } });

  const transport = new MemoryTransport();
  const campaign = { id: campaignId, name: "Ashen Reach" };
  const first = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    now: () => new Date("2026-12-27T10:00:00.000Z"),
  });
  assert.equal(first.pulledRemoteChanges, false);
  const firstManifest = first.manifest;
  assert.equal(firstManifest.updatedAt, "2026-12-27T10:00:00.000Z");
  assert.equal(firstManifest.scenes.length, 1);
  assert.equal(firstManifest.scenes[0]!.version, 0);
  assert.deepEqual(firstManifest.scenes[0]!.assetVisibility, { [assetId]: false });
  assert.equal(firstManifest.assets.length, 1);
  assert.equal(firstManifest.assets[0]!.key, campaignAssetKey(assetId));
  assert.deepEqual(transport.uploadedAssetIds, [assetId]);
  assert.equal(transport.scenePuts, 1);
  const uploadedBytes = await transport.fetchScene(campaignId, sceneKey);
  assert.equal(decodeV1Scene(uploadedBytes).name, "The Gate");

  await syncCampaignToCloud({ repositories, campaign, transport });
  assert.equal(transport.uploadedAssetIds.length, 1);
  assert.equal(transport.scenePuts, 1);
  assert.equal(transport.manifestPuts, 2);

  const latest = await repositories.loadScene(sceneKey);
  assert.ok(latest);
  const renamed = await repositories.saveScene({
    ...latest,
    scene: { ...latest.scene, name: "The Broken Gate", version: 1 },
  }, 0);
  const second = await syncCampaignToCloud({ repositories, campaign, transport });
  assert.equal(transport.scenePuts, 2);
  assert.equal(transport.uploadedAssetIds.length, 1);
  assert.equal(second.manifest.scenes[0]!.name, "The Broken Gate");
  assert.equal(second.manifest.scenes[0]!.version, renamed.scene.version);

  await repositories.deleteScene(sceneKey);
  await repositories.removeAsset(assetId);
  await repositories.deleteCampaign(campaignId);

  const restored = await pullCampaignFromCloud({ repositories, campaignId, transport });
  assert.equal(restored.campaignCreated, true);
  assert.equal(restored.scenesUpdated, 1);
  assert.equal(restored.assetsDownloaded, 1);
  assert.ok((await repositories.listCampaigns()).some((candidate) => candidate.id === campaignId));
  const pulledScene = await repositories.loadScene(sceneKey);
  assert.equal(pulledScene?.scene.version, 1);
  assert.equal(pulledScene?.scene.name, "The Broken Gate");
  assert.deepEqual(await repositories.getSceneMetadata(sceneKey), { assetVisibility: { [assetId]: false } });
  const pulledAsset = await repositories.getAsset(assetId);
  assert.equal(pulledAsset?.type, "image/png");
  assert.deepEqual(new Uint8Array(await pulledAsset!.arrayBuffer()), pngBytes);

  const noopPull = await pullCampaignFromCloud({ repositories, campaignId, transport });
  assert.equal(noopPull.campaignCreated, false);
  assert.equal(noopPull.scenesUpdated, 0);
  assert.equal(noopPull.assetsDownloaded, 0);

  const cloudNewer: V1Scene = { ...pulledScene!.scene, name: "Cloud Revision", version: 2 };
  const newerManifest = {
    ...transport.manifests.get(campaignId)!,
    updatedAt: "2026-12-27T11:00:00.000Z",
    scenes: [{ key: sceneKey, name: "Cloud Revision", version: 2, size: encodeV1Scene(cloudNewer).byteLength }],
  };
  await transport.putScene(campaignId, sceneKey, encodeV1Scene(cloudNewer));
  await transport.putManifest(campaignId, newerManifest);
  const skippedActive = await pullCampaignFromCloud({
    repositories,
    campaignId,
    transport,
    activeSceneKey: sceneKey,
  });
  assert.equal(skippedActive.scenesUpdated, 0);
  assert.equal((await repositories.loadScene(sceneKey))?.scene.name, "The Broken Gate");
  const updated = await pullCampaignFromCloud({ repositories, campaignId, transport });
  assert.equal(updated.scenesUpdated, 1);
  assert.equal((await repositories.loadScene(sceneKey))?.scene.name, "Cloud Revision");
  assert.equal((await repositories.loadScene(sceneKey))?.scene.version, 2);

  await deleteCampaignFromCloud(transport, campaignId);
  assert.equal(transport.manifests.has(campaignId), false);
});

test("campaign sync preserves remote-created scenes and only propagates known local deletions", async () => {
  const repositories = createV1Repositories();
  const transport = new MemoryTransport();
  const campaignId = crypto.randomUUID();
  const localSceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const remoteSceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const remoteAssetId = `${campaignId}/${crypto.randomUUID()}`;
  const campaign = { id: campaignId, name: "Obsidian Campaign" };

  const makeScene = (key: string, name: string, assetId?: string): V1Scene => ({
    id: key,
    name,
    version: 0,
    table: { displayGrid: true, offset: { x: 0, y: 0 }, rotation: 0, scale: 1 },
    layers: [{
      assetLayer: {
        id: `${key}/assets`,
        name: "Assets",
        visible: true,
        type: 0,
        assets: assetId ? {
          [assetId]: {
            id: assetId,
            type: 0,
            size: { width: 64, height: 32 },
            transform: { x: 1, y: 2, rotation: 0, width: 4, height: 2 },
          },
        } : {},
      },
    }],
  });

  await repositories.putCampaign(campaign);
  await repositories.createScene({
    key: localSceneKey,
    campaignId,
    scene: makeScene(localSceneKey, "Local Scene"),
  });
  const initial = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: [],
    knownAssetIds: [],
  });
  assert.equal(initial.pulledRemoteChanges, false);

  // Simulate an MCP create_scene + add_scene_asset writing directly to the cloud while the
  // browser still holds only its previous local snapshot.
  const remoteAssetBytes = new Uint8Array([7, 8, 9, 10]);
  const remoteScene = makeScene(remoteSceneKey, "The Obsidian Spire", remoteAssetId);
  const remoteSceneBytes = encodeV1Scene(remoteScene);
  await transport.putScene(campaignId, remoteSceneKey, remoteSceneBytes);
  await transport.uploadAsset(
    campaignId,
    remoteAssetId,
    new File([remoteAssetBytes], "Obsidian Map.png", { type: "image/png" })
  );
  const remoteManifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: campaign.name },
    updatedAt: "2026-12-27T13:00:00.000Z",
    scenes: [
      ...initial.manifest.scenes,
      {
        key: remoteSceneKey,
        name: "The Obsidian Spire",
        version: 0,
        size: remoteSceneBytes.byteLength,
      },
    ],
    assets: [
      ...initial.manifest.assets,
      {
        id: remoteAssetId,
        key: campaignAssetKey(remoteAssetId),
        contentType: "image/png",
        size: remoteAssetBytes.byteLength,
        name: "Obsidian Map",
      },
    ],
  };
  await transport.putManifest(campaignId, remoteManifest);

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
    ["Local Scene", "The Obsidian Spire"]
  );
  assert.deepEqual(reconciled.manifest.assets.map((asset) => asset.id), [remoteAssetId]);
  assert.equal((await repositories.loadScene(remoteSceneKey))?.scene.name, "The Obsidian Spire");
  const pulledAsset = await repositories.getAsset(remoteAssetId);
  assert.ok(pulledAsset);
  assert.equal(pulledAsset.name, "Obsidian Map.png");
  assert.deepEqual(new Uint8Array(await pulledAsset.arrayBuffer()), remoteAssetBytes);
  assert.ok(transport.scenes.has(`${campaignId}/${remoteSceneKey}`));
  assert.ok(transport.scenes.has(`${campaignId}/${localSceneKey}`));

  // Now that the remote scene is part of the synchronized baseline, deleting it locally must
  // remove it from the cloud.
  await repositories.deleteScene(remoteSceneKey);
  await repositories.removeAsset(remoteAssetId);
  const deleted = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: reconciled.manifest.scenes.map((scene) => scene.key),
    knownAssetIds: reconciled.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(deleted.pulledRemoteChanges, false);
  assert.deepEqual(deleted.manifest.scenes.map((scene) => scene.key), [localSceneKey]);
  assert.deepEqual(deleted.manifest.assets, []);
  assert.equal(transport.scenes.has(`${campaignId}/${remoteSceneKey}`), false);
  assert.equal(transport.assets.has(`${campaignId}/${campaignAssetKey(remoteAssetId)}`), false);
  assert.ok(transport.scenes.has(`${campaignId}/${localSceneKey}`));
});

test("campaign sync reconciles a newer remote revision instead of overwriting it", async () => {
  const repositories = createV1Repositories();
  const transport = new MemoryTransport();
  const campaignId = crypto.randomUUID();
  const sceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const campaign = { id: campaignId, name: "Reconcile Campaign" };
  const localScene: V1Scene = {
    id: sceneKey,
    name: "Local Revision",
    version: 1,
    table: { displayGrid: true, offset: { x: 0, y: 0 }, rotation: 0, scale: 1 },
    layers: [],
  };
  await repositories.putCampaign(campaign);
  const record: V1SceneRecord = { key: sceneKey, campaignId, scene: localScene };
  await repositories.createScene(record);
  const initial = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: [],
    knownAssetIds: [],
  });

  const cloudScene: V1Scene = { ...localScene, name: "Cloud Revision", version: 2 };
  const cloudBytes = encodeV1Scene(cloudScene);
  await transport.putScene(campaignId, sceneKey, cloudBytes);
  const cloudManifest: CloudCampaignManifest = {
    ...initial.manifest,
    updatedAt: "2026-12-27T14:00:00.000Z",
    scenes: [{
      key: sceneKey,
      name: "Cloud Revision",
      version: 2,
      size: cloudBytes.byteLength,
    }],
  };
  await transport.putManifest(campaignId, cloudManifest);
  const putsBefore = transport.scenePuts;

  const result = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: initial.manifest.scenes.map((scene) => scene.key),
    knownAssetIds: initial.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(result.pulledRemoteChanges, true);
  assert.equal(transport.scenePuts, putsBefore);
  assert.equal(result.manifest.scenes[0]?.name, "Cloud Revision");
  assert.equal(result.manifest.scenes[0]?.version, 2);
  assert.equal((await repositories.loadScene(sceneKey))?.scene.name, "Cloud Revision");
  assert.equal((await repositories.loadScene(sceneKey))?.scene.version, 2);
});

test("campaign sync retries when the manifest changes between fetch and write", async () => {
  const repositories = createV1Repositories();
  const campaignId = crypto.randomUUID();
  const localSceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const remoteSceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const campaign = { id: campaignId, name: "Retry Campaign" };
  await repositories.putCampaign(campaign);
  await repositories.createScene({
    key: localSceneKey,
    campaignId,
    scene: { id: localSceneKey, name: "Local Scene", version: 0, layers: [] },
  });

  class ConflictingTransport extends MemoryTransport {
    conflicts = 1;
    override async putManifest(campaignId: string, manifest: CloudCampaignManifest): Promise<void> {
      if (this.conflicts > 0) {
        this.conflicts -= 1;
        // A remote writer creates a scene after our fetch but before our write.
        const remoteScene: V1Scene = { id: remoteSceneKey, name: "Remote Race Scene", version: 0, layers: [] };
        const remoteBytes = encodeV1Scene(remoteScene);
        await super.putScene(campaignId, remoteSceneKey, remoteBytes);
        await super.putManifest(campaignId, {
          schema: CLOUD_MANIFEST_SCHEMA,
          campaign: { id: campaignId, name: campaign.name },
          updatedAt: "2026-12-27T16:00:00.000Z",
          scenes: [
            ...manifest.scenes,
            { key: remoteSceneKey, name: "Remote Race Scene", version: 0, size: remoteBytes.byteLength },
          ],
          assets: manifest.assets,
        });
        const conflict = new Error("The campaign changed in the cloud while syncing. Retry the sync.");
        conflict.name = "CloudManifestConflictError";
        throw conflict;
      }
      await super.putManifest(campaignId, manifest);
    }
  }

  const transport = new ConflictingTransport();
  const result = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    knownSceneKeys: [],
    knownAssetIds: [],
  });
  assert.equal(transport.conflicts, 0);
  assert.deepEqual(
    result.manifest.scenes.map((scene) => scene.key).sort(),
    [localSceneKey, remoteSceneKey].sort()
  );
  assert.equal((await repositories.loadScene(remoteSceneKey))?.scene.name, "Remote Race Scene");
  assert.ok(transport.scenes.has(`${campaignId}/${remoteSceneKey}`));
});

test("cloud sync state persists the known remote baseline", async () => {
  const store = createCloudSyncStateStore(`sync-state-test-${crypto.randomUUID()}`);
  const state = {
    "campaign-1": {
      enabled: true,
      lastSyncedAt: "2026-12-27T12:00:00.000Z",
      syncedSceneKeys: ["campaign-1/scene-1"],
      syncedAssetIds: ["campaign-1/asset-1"],
    },
  };
  await store.save(state);
  assert.deepEqual(await store.load(), state);
});

test("campaign sync without a baseline preserves remote-only scenes", async () => {
  const repositories = createV1Repositories();
  const transport = new MemoryTransport();
  const campaignId = crypto.randomUUID();
  const remoteSceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const campaign = { id: campaignId, name: "Legacy Campaign" };
  await repositories.putCampaign(campaign);
  const remoteScene: V1Scene = {
    id: remoteSceneKey,
    name: "Remote Scene",
    version: 0,
    layers: [],
  };
  const remoteBytes = encodeV1Scene(remoteScene);
  await transport.putScene(campaignId, remoteSceneKey, remoteBytes);
  await transport.putManifest(campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: campaign.name },
    updatedAt: "2026-12-27T15:00:00.000Z",
    scenes: [{
      key: remoteSceneKey,
      name: "Remote Scene",
      version: 0,
      size: remoteBytes.byteLength,
    }],
    assets: [],
  });

  const result = await syncCampaignToCloud({ repositories, campaign, transport });
  assert.equal(result.manifest.scenes.some((scene) => scene.key === remoteSceneKey), true);
  assert.equal(transport.scenes.has(`${campaignId}/${remoteSceneKey}`), true);
  assert.equal((await repositories.loadScene(remoteSceneKey))?.scene.name, "Remote Scene");
});

test("single-scene cloud pull downloads only the selected scene and its assets", async () => {
  const repositories = createV1Repositories();
  const transport = new MemoryTransport();
  const campaignId = crypto.randomUUID();
  const sceneAKey = `${campaignId}/${crypto.randomUUID()}`;
  const sceneBKey = `${campaignId}/${crypto.randomUUID()}`;
  const assetA = `${campaignId}/${crypto.randomUUID()}`;
  const assetB = `${campaignId}/${crypto.randomUUID()}`;

  const makeScene = (key: string, name: string, assetId: string): V1Scene => ({
    id: key,
    name,
    version: 3,
    table: { displayGrid: true, offset: { x: 0, y: 0 }, rotation: 0, scale: 1 },
    layers: [{
      assetLayer: {
        id: `${key}/assets`,
        name: "Assets",
        visible: true,
        type: 0,
        assets: {
          [assetId]: {
            id: assetId,
            type: 0,
            size: { width: 10, height: 10 },
            transform: { x: 0, y: 0, rotation: 0, width: 10, height: 10 },
          },
        },
      },
    }],
  });
  await transport.putScene(campaignId, sceneAKey, encodeV1Scene(makeScene(sceneAKey, "Scene A", assetA)));
  await transport.putScene(campaignId, sceneBKey, encodeV1Scene(makeScene(sceneBKey, "Scene B", assetB)));
  await transport.uploadAsset(campaignId, assetA, new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
  await transport.uploadAsset(campaignId, assetB, new File([new Uint8Array([4, 5, 6])], "b.png", { type: "image/png" }));
  await transport.putManifest(campaignId, {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Cloud Library" },
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [
      { key: sceneAKey, name: "Scene A", version: 3, size: 10 },
      { key: sceneBKey, name: "Scene B", version: 3, size: 10 },
    ],
    assets: [
      { id: assetA, key: campaignAssetKey(assetA), contentType: "image/png", size: 3, name: "Scene A Map" },
      { id: assetB, key: campaignAssetKey(assetB), contentType: "image/png", size: 3 },
    ],
  });

  const first = await pullSceneFromCloud({ repositories, campaignId, sceneKey: sceneAKey, transport });
  assert.equal(first.sceneDownloaded, true);
  assert.equal(first.assetsDownloaded, 1);
  assert.ok((await repositories.listCampaigns()).some((campaign) => campaign.id === campaignId));
  assert.equal((await repositories.loadScene(sceneAKey))?.scene.name, "Scene A");
  assert.equal((await repositories.loadScene(sceneBKey)), null);
  const restoredAssetA = await repositories.getAsset(assetA);
  assert.ok(restoredAssetA);
  assert.equal(restoredAssetA.name, "Scene A Map.png");
  assert.equal(await repositories.getAsset(assetB), null);

  const repeat = await pullSceneFromCloud({ repositories, campaignId, sceneKey: sceneAKey, transport });
  assert.equal(repeat.sceneDownloaded, false);
  assert.equal(repeat.assetsDownloaded, 0);

  const second = await pullSceneFromCloud({ repositories, campaignId, sceneKey: sceneBKey, transport });
  assert.equal(second.sceneDownloaded, true);
  assert.equal(second.assetsDownloaded, 1);
  assert.equal((await repositories.loadScene(sceneBKey))?.scene.name, "Scene B");
  assert.ok(await repositories.getAsset(assetB));
});

test("server campaign storage validates uploads, lists summaries, and removes stale blobs", async () => {
  const store = new MemoryCloudBlobStore();
  const userId = crypto.randomUUID();
  const campaignId = crypto.randomUUID();
  const sceneKey = `${campaignId}/${crypto.randomUUID()}`;
  const assetId = `${campaignId}/${crypto.randomUUID()}`;
  const assetKey = campaignAssetKey(assetId);
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: campaignId, name: "Ashen Reach" },
    updatedAt: "2026-12-27T10:00:00.000Z",
    scenes: [{ key: sceneKey, name: "The Gate", version: 0, size: 4 }],
    assets: [{ id: assetId, key: assetKey, contentType: "image/png", size: 3 }],
  };

  await assert.rejects(
    saveUserCloudCampaignManifest(store, userId, campaignId, manifest),
    /is missing/
  );
  await putUserCloudScene(store, userId, campaignId, sceneKey, new Uint8Array([1, 2, 3, 4]));
  await store.putBytes(campaignAssetPath(userId, campaignId, assetKey), new Uint8Array([7, 8, 9]), "image/png");
  await store.putBytes(
    `fantassist/users/${userId}/campaigns/${campaignId}/scenes/stale.bin`,
    new Uint8Array([0]),
    "application/octet-stream"
  );
  const saved = await saveUserCloudCampaignManifest(store, userId, campaignId, manifest);
  assert.equal(saved.campaign.name, "Ashen Reach");
  await assert.rejects(
    () => saveUserCloudCampaignManifest(store, userId, campaignId, {
      ...manifest,
      updatedAt: "2026-12-27T10:05:00.000Z",
    }, { expectedUpdatedAt: "2026-12-27T09:00:00.000Z" }),
    (error: unknown) => error instanceof ServerManifestConflictError
  );
  const conditional = await saveUserCloudCampaignManifest(store, userId, campaignId, {
    ...manifest,
    updatedAt: "2026-12-27T10:05:00.000Z",
  }, { expectedUpdatedAt: manifest.updatedAt });
  assert.equal(conditional.updatedAt, "2026-12-27T10:05:00.000Z");
  assert.equal(
    store.names().some((name) => name.includes("/scenes/stale.bin")),
    false
  );

  const campaigns = await listUserCloudCampaigns(store, userId);
  assert.equal(campaigns.length, 1);
  assert.equal(campaigns[0]!.id, campaignId);
  assert.equal(campaigns[0]!.sceneCount, 1);
  assert.equal(campaigns[0]!.assetCount, 1);
  assert.equal(campaigns[0]!.totalBytes, 7);

  await saveUserCloudCampaignManifest(store, userId, campaignId, {
    ...manifest,
    updatedAt: "2026-12-27T12:00:00.000Z",
    scenes: [],
    assets: [],
  });
  assert.deepEqual(store.names(), [campaignManifestPath(userId, campaignId)]);

  await deleteUserCloudCampaign(store, userId, campaignId);
  assert.deepEqual(store.names(), []);
});

test("campaign sync propagates remote scene deletions instead of resurrecting scenes", async () => {
  const repositories = createV1Repositories();
  const transport = new MemoryTransport();
  const campaignId = crypto.randomUUID();
  const campaign = { id: campaignId, name: "Remote Delete Campaign" };
  const keyA = `${campaignId}/${crypto.randomUUID()}`;
  const keyB = `${campaignId}/${crypto.randomUUID()}`;
  await repositories.putCampaign(campaign);
  for (const [key, name] of [[keyA, "North Hall"], [keyB, "South Hall"]] as const) {
    await repositories.createScene({
      key,
      campaignId,
      scene: { id: key, name, version: 0, layers: [] },
    });
  }
  const synced = await syncCampaignToCloud({
    repositories,
    campaign,
    transport,
    now: () => new Date("2026-12-27T12:00:00.000Z"),
  });
  const baseline = synced.manifest.scenes.map((scene) => scene.key);
  assert.deepEqual([...baseline].sort(), [keyA, keyB].sort());

  const manifest = await transport.fetchManifest(campaignId);
  assert.ok(manifest);
  await transport.putManifest(campaignId, {
    ...manifest,
    updatedAt: "2026-12-27T12:05:00.000Z",
    scenes: manifest.scenes.filter((scene) => scene.key !== keyA),
  });

  await pullCampaignFromCloud({
    repositories,
    campaignId,
    transport,
    knownSceneKeys: baseline,
  });
  assert.equal(await repositories.loadScene(keyA), null);
  assert.ok(await repositories.loadScene(keyB));

  // A local sync after a remote deletion must not re-upload the deleted scene.
  const secondCampaignId = crypto.randomUUID();
  const secondCampaign = { id: secondCampaignId, name: "Remote Delete Sync" };
  const keyE = `${secondCampaignId}/${crypto.randomUUID()}`;
  const keyF = `${secondCampaignId}/${crypto.randomUUID()}`;
  await repositories.putCampaign(secondCampaign);
  for (const [key, name] of [[keyE, "East Hall"], [keyF, "West Hall"]] as const) {
    await repositories.createScene({
      key,
      campaignId: secondCampaignId,
      scene: { id: key, name, version: 0, layers: [] },
    });
  }
  const secondSynced = await syncCampaignToCloud({
    repositories,
    campaign: secondCampaign,
    transport,
    now: () => new Date("2026-12-27T12:10:00.000Z"),
  });
  const secondBaseline = secondSynced.manifest.scenes.map((scene) => scene.key);
  const secondManifest = await transport.fetchManifest(secondCampaignId);
  assert.ok(secondManifest);
  await transport.putManifest(secondCampaignId, {
    ...secondManifest,
    updatedAt: "2026-12-27T12:15:00.000Z",
    scenes: secondManifest.scenes.filter((scene) => scene.key !== keyE),
  });
  const reconciled = await syncCampaignToCloud({
    repositories,
    campaign: secondCampaign,
    transport,
    knownSceneKeys: secondBaseline,
    knownAssetIds: secondSynced.manifest.assets.map((asset) => asset.id),
  });
  assert.equal(reconciled.pulledRemoteChanges, true);
  assert.deepEqual(reconciled.manifest.scenes.map((scene) => scene.key), [keyF]);
  assert.equal(await repositories.loadScene(keyE), null);
  assert.ok(await repositories.loadScene(keyF));
  assert.ok(transport.scenes.has(`${secondCampaignId}/${keyF}`));
  assert.equal(transport.scenes.has(`${secondCampaignId}/${keyE}`), false);
});
