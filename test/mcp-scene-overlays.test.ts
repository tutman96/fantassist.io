import assert from "node:assert/strict";
import test from "node:test";

import { CLOUD_MANIFEST_SCHEMA, type CloudCampaignManifest } from "../src/cloud/contracts";
import { getUserCloudScene, saveUserCloudCampaignManifest } from "../src/cloud/server/campaigns";
import { createCloudScene, getCloudSceneState } from "../src/cloud/server/scene-editing";
import {
  addCloudSceneEffect,
  addCloudSceneFogPolygon,
  addCloudSceneLight,
  addCloudSceneWall,
  applyCloudSceneOperations,
  removeCloudSceneEffect,
  removeCloudSceneFogPolygon,
  removeCloudSceneLight,
  removeCloudSceneWall,
  updateCloudSceneEffect,
  updateCloudSceneFogPolygon,
  updateCloudSceneLight,
  updateCloudSceneWall,
} from "../src/cloud/server/scene-overlays";
import { projectV1Scene } from "../src/persistence/v1/scene-adapter";
import { decodeV1Scene } from "../src/persistence/v1/scene-codec";
import { MemoryCloudBlobStore } from "./support/memory-blob-store";

const USER_ID = "overlay-user";
const CAMPAIGN_ID = "overlay-campaign";

async function seedScene(): Promise<{ store: MemoryCloudBlobStore; sceneKey: string; fogLayerId: string }> {
  const store = new MemoryCloudBlobStore();
  const manifest: CloudCampaignManifest = {
    schema: CLOUD_MANIFEST_SCHEMA,
    campaign: { id: CAMPAIGN_ID, name: "Overlay Campaign" },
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

async function readFogState(store: MemoryCloudBlobStore, sceneKey: string) {
  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  const fog = state.layers.find((layer) => layer.type === "fog");
  if (!fog || fog.type !== "fog") throw new Error("Expected a fog layer");
  return { state, fog };
}

test("MCP fog, clear-fog, and wall tools use normal scene grid coordinates and persist V1 geometry", async () => {
  const { store, sceneKey, fogLayerId } = await seedScene();
  const initialState = await getCloudSceneState(store, USER_ID, sceneKey);
  assert.equal(initialState.table.gridUnitFeet, 5);
  assert.ok(initialState.table.bounds.width > 0);
  assert.ok(initialState.table.bounds.height > 0);

  const fogResult = await addCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "fog",
    vertices: [
      { x: 2, y: 2 },
      { x: 10, y: 2 },
      { x: 10, y: 8 },
      { x: 2, y: 8 },
      { x: 2, y: 2 },
    ],
  });
  assert.equal(fogResult.layerId, fogLayerId);
  assert.equal(fogResult.polygonIndex, 0);
  assert.equal(fogResult.scene.version, 1);
  assert.equal(fogResult.polygon.vertices.length, 4);
  assert.equal(fogResult.polygon.visibleOnTable, true);

  const clearResult = await addCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "clear",
    vertices: [
      { x: 4, y: 3 },
      { x: 8, y: 3 },
      { x: 8, y: 6 },
      { x: 4, y: 6 },
    ],
    visibleOnTable: false,
  });
  assert.equal(clearResult.polygonIndex, 0);
  assert.equal(clearResult.scene.version, 2);

  let { fog } = await readFogState(store, sceneKey);
  assert.equal(fog.fogPolygons.length, 1);
  assert.equal(fog.fogClearPolygons.length, 1);
  assert.equal(fog.fogClearPolygons[0]?.visibleOnTable, false);
  assert.deepEqual(fog.fogPolygons[0]?.vertices, [
    { x: 2, y: 2 },
    { x: 10, y: 2 },
    { x: 10, y: 8 },
    { x: 2, y: 8 },
  ]);

  const updatedFog = await updateCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "fog",
    polygonIndex: 0,
    vertices: [
      { x: 1, y: 1 },
      { x: 6, y: 1 },
      { x: 6, y: 5 },
    ],
    visibleOnTable: false,
  });
  assert.equal(updatedFog.scene.version, 3);
  assert.deepEqual(updatedFog.polygon.vertices, [
    { x: 1, y: 1 },
    { x: 6, y: 1 },
    { x: 6, y: 5 },
  ]);
  assert.equal(updatedFog.polygon.visibleOnTable, false);

  const wallResult = await addCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    vertices: [
      { x: 12, y: 2 },
      { x: 16, y: 2 },
      { x: 16, y: 6 },
      { x: 12, y: 2 },
    ],
  });
  assert.equal(wallResult.wallIndex, 0);
  assert.equal(wallResult.scene.version, 4);
  assert.equal(wallResult.wall.vertices.length, 4);

  ({ fog } = await readFogState(store, sceneKey));
  assert.equal(fog.walls.length, 1);
  assert.deepEqual(fog.walls[0]?.vertices, [
    { x: 12, y: 2 },
    { x: 16, y: 2 },
    { x: 16, y: 6 },
    { x: 12, y: 2 },
  ]);

  const updatedWall = await updateCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    wallIndex: 0,
    vertices: [
      { x: 12, y: 4 },
      { x: 18, y: 4 },
    ],
    visibleOnTable: false,
  });
  assert.equal(updatedWall.wall.vertices.length, 2);
  assert.equal(updatedWall.wall.visibleOnTable, false);

  const sceneBytes = await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey);
  assert.ok(sceneBytes);
  const projected = projectV1Scene(decodeV1Scene(sceneBytes));
  const projectedFog = projected.layers.find((layer) => layer.type === "fog");
  assert.ok(projectedFog && projectedFog.type === "fog");
  assert.equal(projectedFog.fogPolygons.length, 1);
  assert.equal(projectedFog.fogPolygons[0]?.visibleOnTable, false);
  assert.equal(projectedFog.fogClearPolygons[0]?.visibleOnTable, false);
  assert.equal(projectedFog.obstructionPolygons[0]?.vertices.length, 2);

  const removedClear = await removeCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "clear",
    polygonIndex: 0,
  });
  assert.equal(removedClear.removedIndex, 0);
  assert.equal(removedClear.scene.version, 6);
  const removedWall = await removeCloudSceneWall({ store, userId: USER_ID, sceneKey, wallIndex: 0 });
  assert.equal(removedWall.scene.version, 7);
  const removedFog = await removeCloudSceneFogPolygon({
    store,
    userId: USER_ID,
    sceneKey,
    collection: "fog",
    polygonIndex: 0,
  });
  assert.equal(removedFog.scene.version, 8);
  ({ fog } = await readFogState(store, sceneKey));
  assert.equal(fog.fogPolygons.length, 0);
  assert.equal(fog.fogClearPolygons.length, 0);
  assert.equal(fog.walls.length, 0);
});

test("MCP fog, wall, and polygon tools validate geometry and indexes", async () => {
  const { store, sceneKey } = await seedScene();
  await assert.rejects(
    () => addCloudSceneFogPolygon({
      store,
      userId: USER_ID,
      sceneKey,
      collection: "fog",
      vertices: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    }),
    /at least three vertices/
  );
  await assert.rejects(
    () => addCloudSceneWall({
      store,
      userId: USER_ID,
      sceneKey,
      vertices: [{ x: 1, y: 1 }, { x: 1, y: 1 }],
    }),
    /at least two distinct vertices/
  );
  await assert.rejects(
    () => addCloudSceneFogPolygon({
      store,
      userId: USER_ID,
      sceneKey,
      collection: "clear",
      layerId: "missing-layer",
      vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
    }),
    /Unknown fog layer/
  );
  await assert.rejects(
    () => updateCloudSceneFogPolygon({
      store,
      userId: USER_ID,
      sceneKey,
      collection: "fog",
      polygonIndex: 0,
    }),
    /Provide at least one/
  );
  await assert.rejects(
    () => updateCloudSceneWall({
      store,
      userId: USER_ID,
      sceneKey,
      wallIndex: 0,
      visibleOnTable: false,
    }),
    /Unknown wall index/
  );
  await assert.rejects(
    () => removeCloudSceneFogPolygon({
      store,
      userId: USER_ID,
      sceneKey,
      collection: "fog",
      polygonIndex: 3,
    }),
    /Unknown fog polygon index/
  );
});

test("MCP light tools default to torch-like radii, convert feet, update partially, and remove", async () => {
  const { store, sceneKey, fogLayerId } = await seedScene();
  const defaultLight = await addCloudSceneLight({
    store,
    userId: USER_ID,
    sceneKey,
    light: { position: { x: 5, y: 6 } },
  });
  assert.equal(defaultLight.layerId, fogLayerId);
  assert.equal(defaultLight.lightIndex, 0);
  assert.equal(defaultLight.light.brightLightDistance, 4);
  assert.equal(defaultLight.light.dimLightDistance, 8);
  assert.equal(defaultLight.light.brightRadiusFeet, 20);
  assert.equal(defaultLight.light.dimRadiusFeet, 40);
  assert.deepEqual(defaultLight.light.color, { r: 255, g: 255, b: 255, a: 255 });
  assert.equal(defaultLight.scene.version, 1);

  const flame = await addCloudSceneLight({
    store,
    userId: USER_ID,
    sceneKey,
    light: {
      position: { x: 10, y: 4 },
      brightLightDistance: 2,
      dimLightDistance: 4,
      color: { r: 255, g: 167, b: 117 },
    },
    index: 0,
  });
  assert.equal(flame.lightIndex, 0);
  assert.equal(flame.scene.version, 2);
  assert.deepEqual(flame.light.color, { r: 255, g: 167, b: 117, a: 255 });
  assert.equal(flame.light.dimRadiusFeet, 20);

  const { fog } = await readFogState(store, sceneKey);
  assert.equal(fog.lights.length, 2);
  assert.deepEqual(fog.lights[0]?.position, { x: 10, y: 4 });
  assert.deepEqual(fog.lights[1]?.position, { x: 5, y: 6 });

  const updated = await updateCloudSceneLight({
    store,
    userId: USER_ID,
    sceneKey,
    lightIndex: 1,
    position: { x: 7, y: 8 },
    brightLightDistance: 6,
    dimLightDistance: 12,
    color: { r: 190, g: 190, b: 255, a: 220 },
  });
  assert.equal(updated.scene.version, 3);
  assert.equal(updated.light.brightLightDistance, 6);
  assert.equal(updated.light.dimLightDistance, 12);
  assert.equal(updated.light.brightRadiusFeet, 30);
  assert.deepEqual(updated.light.position, { x: 7, y: 8 });
  assert.deepEqual(updated.light.color, { r: 190, g: 190, b: 255, a: 220 });

  await assert.rejects(
    () => addCloudSceneLight({
      store,
      userId: USER_ID,
      sceneKey,
      light: { position: { x: 1, y: 1 }, brightLightDistance: 10, dimLightDistance: 8 },
    }),
    /cannot exceed/
  );
  await assert.rejects(
    () => updateCloudSceneLight({
      store,
      userId: USER_ID,
      sceneKey,
      lightIndex: 0,
      brightLightDistance: 5,
    }),
    /cannot exceed/
  );
  await assert.rejects(
    () => updateCloudSceneLight({
      store,
      userId: USER_ID,
      sceneKey,
      lightIndex: 5,
      position: { x: 0, y: 0 },
    }),
    /Unknown light index/
  );
  await assert.rejects(
    () => updateCloudSceneLight({
      store,
      userId: USER_ID,
      sceneKey,
      lightIndex: 0,
    }),
    /Provide at least one/
  );
  await assert.rejects(
    () => addCloudSceneLight({
      store,
      userId: USER_ID,
      sceneKey,
      light: { position: { x: 0, y: 0 }, color: { r: 300, g: 0, b: 0 } },
    }),
    /integer from 0 to 255/
  );

  const removed = await removeCloudSceneLight({ store, userId: USER_ID, sceneKey, lightIndex: 0 });
  assert.equal(removed.removedIndex, 0);
  assert.equal(removed.scene.version, 4);
  const after = await readFogState(store, sceneKey);
  assert.equal(after.fog.lights.length, 1);
  assert.deepEqual(after.fog.lights[0]?.position, { x: 7, y: 8 });
});

test("MCP effect tools create an effects layer, apply kind defaults/presets, update, validate, and remove", async () => {
  const { store, sceneKey } = await seedScene();
  assert.equal((await getCloudSceneState(store, USER_ID, sceneKey)).layers.some((layer) => layer.type === "effects"), false);

  const rain = await addCloudSceneEffect({
    store,
    userId: USER_ID,
    sceneKey,
    effect: {
      kind: "rain",
      vertices: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 8 }, { x: 0, y: 8 }],
    },
  });
  assert.equal(rain.scene.version, 1);
  assert.equal(rain.effect.kind, "rain");
  assert.equal(rain.effect.name, "Rain");
  assert.equal(rain.effect.density, 3.5);
  assert.equal(rain.effect.speed, 9);
  assert.equal(rain.effect.dropSize, 0.3);
  assert.deepEqual(rain.effect.color, { r: 166, g: 211, b: 255 });
  assert.equal(rain.effect.opacity, 0.2);

  const cloud = await addCloudSceneEffect({
    store,
    userId: USER_ID,
    sceneKey,
    effect: {
      kind: "cloud",
      name: "Poison Cloud",
      vertices: [{ x: 4, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 7 }, { x: 4, y: 7 }],
      color: { r: 91, g: 166, b: 82 },
      opacity: 0.58,
      coverage: 0.55,
      speed: 0.12,
      scale: 2.5,
      turbulence: 0.8,
      seed: 12345,
    },
    layerId: rain.layerId,
  });
  assert.equal(cloud.scene.version, 2);
  assert.equal(cloud.layerId, rain.layerId);
  assert.equal(cloud.effect.kind, "cloud");
  assert.equal(cloud.effect.name, "Poison Cloud");
  assert.equal(cloud.effect.seed, 12345);
  assert.deepEqual(cloud.effect.color, { r: 91, g: 166, b: 82 });

  const fire = await addCloudSceneEffect({
    store,
    userId: USER_ID,
    sceneKey,
    effect: {
      kind: "wall-of-fire",
      vertices: [{ x: 2, y: 10 }, { x: 12, y: 10 }],
      width: 1.5,
      intensity: 0.9,
    },
  });
  assert.equal(fire.scene.version, 3);
  assert.equal(fire.effect.kind, "wall-of-fire");
  assert.equal(fire.effect.width, 1.5);
  assert.equal(fire.effect.intensity, 0.9);
  assert.equal(fire.effect.turbulence, 0.78);

  let state = await getCloudSceneState(store, USER_ID, sceneKey);
  const effectsLayer = state.layers.find((layer) => layer.type === "effects");
  assert.ok(effectsLayer && effectsLayer.type === "effects");
  assert.equal(effectsLayer.effects.length, 3);
  assert.deepEqual(effectsLayer.effects.map((effect) => effect.kind), ["wall-of-fire", "cloud", "rain"]);

  const updated = await updateCloudSceneEffect({
    store,
    userId: USER_ID,
    sceneKey,
    effectId: cloud.effect.id,
    update: {
      name: "Thick Poison",
      opacity: 0.7,
      coverage: 0.75,
      vertices: [{ x: 4, y: 2 }, { x: 11, y: 2 }, { x: 11, y: 7 }, { x: 4, y: 7 }],
    },
  });
  assert.equal(updated.scene.version, 4);
  assert.equal(updated.effect.kind, "cloud");
  assert.equal(updated.effect.name, "Thick Poison");
  assert.equal(updated.effect.opacity, 0.7);
  assert.equal(updated.effect.coverage, 0.75);
  assert.equal(updated.effect.scale, 2.5);
  assert.equal(updated.effect.turbulence, 0.8);
  assert.equal(updated.effect.vertices[1]?.x, 11);

  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: {
        kind: "cloud",
        vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
        dropSize: 0.5,
      },
    }),
    /dropSize is not valid for cloud effects/
  );
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: {
        kind: "wall-of-fire",
        vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
        width: 10,
      },
    }),
    /width must be between 0.1 and 6/
  );
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: {
        kind: "embers",
        vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
      },
    }),
    /at least three vertices/
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effectId: cloud.effect.id,
      update: {},
    }),
    /Provide at least one/
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effectId: "missing-effect",
      update: { opacity: 0.5 },
    }),
    /Unknown effect/
  );
  await assert.rejects(
    () => updateCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effectId: cloud.effect.id,
      update: { dropSize: 0.4 },
    }),
    /dropSize is not valid for cloud effects/
  );

  const removed = await removeCloudSceneEffect({
    store,
    userId: USER_ID,
    sceneKey,
    effectId: cloud.effect.id,
  });
  assert.equal(removed.removedEffectId, cloud.effect.id);
  assert.equal(removed.scene.version, 5);
  state = removed.scene;
  const remaining = state.layers.find((layer) => layer.type === "effects");
  assert.ok(remaining && remaining.type === "effects");
  assert.deepEqual(remaining.effects.map((effect) => effect.name), ["Wall of Fire", "Rain"]);
});

test("MCP update_scene_environment persists scene environment in the V1 proto and validates ranges", async () => {
  const { store, sceneKey } = await seedScene();
  const initial = await getCloudSceneState(store, USER_ID, sceneKey);
  assert.deepEqual(initial.environment, {
    grid: { color: null, opacity: 0.3 },
    ambient: { color: { r: 255, g: 255, b: 255 }, intensity: 0.06 },
  });

  const result = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [{
      op: "update_scene_environment",
      gridColor: { r: 255, g: 96, b: 12 },
      gridOpacity: 0.45,
      ambientColor: { r: 180, g: 210, b: 255 },
      ambientIntensity: 0.15,
    }],
  });
  const scene = result.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  assert.equal(scene.version, 1);
  assert.deepEqual(scene.environment, {
    grid: { color: { r: 255, g: 96, b: 12 }, opacity: 0.45 },
    ambient: { color: { r: 180, g: 210, b: 255 }, intensity: 0.15 },
  });
  const persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  assert.deepEqual(persisted.environment, {
    grid: { color: { r: 255, g: 96, b: 12 }, opacity: 0.45 },
    ambient: { color: { r: 180, g: 210, b: 255 }, intensity: 0.15 },
  });

  const cleared = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    expectedVersion: 1,
    includeScene: true,
    operations: [{ op: "update_scene_environment", gridColor: null, ambientIntensity: 0 }],
  });
  const clearedScene = cleared.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  assert.equal(clearedScene.version, 2);
  assert.equal(clearedScene.environment.grid.color, null);
  assert.equal(clearedScene.environment.grid.opacity, 0.45);
  assert.equal(clearedScene.environment.ambient.intensity, 0);

  const versionBeforeFailure = clearedScene.version;
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_scene_environment", gridOpacity: 1.5 }],
    }),
    /gridOpacity must be between 0 and 1/
  );
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_scene_environment", ambientColor: { r: 300, g: 0, b: 0 } }],
    }),
    /ambientColor\.r must be an integer from 0 to 255/
  );
  assert.equal((await getCloudSceneState(store, USER_ID, sceneKey)).version, versionBeforeFailure);
});

test("MCP wall operations persist door and window kinds with live open state", async () => {
  const { store, sceneKey } = await seedScene();
  const added = await addCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    name: "East Door",
    kind: "door",
    vertices: [{ x: 4, y: 4 }, { x: 4, y: 8 }],
  });
  assert.equal(added.wall.obstructionKind, "door");
  assert.equal(added.wall.open, false);
  let state = await getCloudSceneState(store, USER_ID, sceneKey);
  let fog = state.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  assert.equal(fog.walls[0]?.obstructionKind, "door");
  assert.equal(fog.walls[0]?.open, false);
  let persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  let persistedWall = persisted.layers.find((layer) => layer.fogLayer)?.fogLayer?.obstructionPolygons[0];
  assert.equal(persistedWall?.obstructionKind, 1);
  assert.equal(persistedWall?.open, undefined);

  const opened = await updateCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    wallId: added.wall.id!,
    open: true,
  });
  assert.equal(opened.wall.open, true);
  assert.equal(opened.scene.version, 2);
  persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  persistedWall = persisted.layers.find((layer) => layer.fogLayer)?.fogLayer?.obstructionPolygons[0];
  assert.equal(persistedWall?.open, true);

  const closed = await updateCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    wallId: added.wall.id!,
    open: false,
  });
  assert.equal(closed.wall.open, false);
  persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  persistedWall = persisted.layers.find((layer) => layer.fogLayer)?.fogLayer?.obstructionPolygons[0];
  assert.equal(persistedWall?.open, undefined);

  const window = await addCloudSceneWall({
    store,
    userId: USER_ID,
    sceneKey,
    kind: "window",
    vertices: [{ x: 8, y: 4 }, { x: 8, y: 8 }],
  });
  assert.equal(window.wall.obstructionKind, "window");
  assert.equal(window.wall.open, false);
  await assert.rejects(
    () => addCloudSceneWall({
      store,
      userId: USER_ID,
      sceneKey,
      kind: "window",
      open: true,
      vertices: [{ x: 10, y: 4 }, { x: 10, y: 8 }],
    }),
    /Only doors and portcullises can be open/
  );
  await assert.rejects(
    () => updateCloudSceneWall({
      store,
      userId: USER_ID,
      sceneKey,
      wallId: window.wall.id!,
      open: true,
    }),
    /Only doors and portcullises can be open/
  );

  const batch = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [
      {
        op: "add_wall",
        id: "gate-1",
        kind: "portcullis",
        open: true,
        vertices: [{ x: 12, y: 4 }, { x: 12, y: 8 }],
      },
      { op: "update_wall", wallId: "gate-1", open: false },
    ],
  });
  state = batch.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  fog = state.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  const gate = fog.walls.find((wall) => wall.id === "gate-1");
  assert.equal(gate?.obstructionKind, "portcullis");
  assert.equal(gate?.open, false);
});

test("MCP markers and live play persist unique-colored vision indicators and explored state", async () => {
  const { store, sceneKey } = await seedScene();
  const added = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [
      { op: "update_live_play", active: true, visionRadius: 5 },
      { op: "add_marker", id: "marker-a", name: "Aria", position: { x: 5, y: 5 } },
      { op: "add_marker", id: "marker-b", name: "Borin", position: { x: 30, y: 15 }, visionEnabled: false },
    ],
  });
  let state = added.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  const markerLayer = state.layers.find((layer) => layer.type === "markers");
  assert.ok(markerLayer && markerLayer.type === "markers");
  assert.equal(markerLayer.markers.length, 2);
  assert.equal(markerLayer.markers[0].name, "Aria");
  assert.deepEqual(markerLayer.markers[0].position, { x: 5, y: 5 });
  assert.equal(markerLayer.markers[0].visionEnabled, true);
  assert.equal(markerLayer.markers[1].visionEnabled, false);
  assert.notDeepEqual(markerLayer.markers[0].color, markerLayer.markers[1].color);
  assert.equal(state.livePlay.active, true);
  assert.equal(state.livePlay.visionRadius, 5);
  assert.equal(state.livePlay.visionRadiusFeet, 25);
  assert.ok(state.livePlay.explored && state.livePlay.explored.revealedCells > 0);
  const revealedWithOneMarker = state.livePlay.explored!.revealedCells;

  const enabled = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [{ op: "update_marker", markerId: "marker-b", visionEnabled: true, color: { r: 250, g: 120, b: 30 } }],
  });
  state = enabled.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  const updatedLayer = state.layers.find((layer) => layer.type === "markers");
  assert.ok(updatedLayer && updatedLayer.type === "markers");
  assert.equal(updatedLayer.markers[1].visionEnabled, true);
  assert.deepEqual(updatedLayer.markers[1].color, { r: 250, g: 120, b: 30 });
  assert.ok(state.livePlay.explored && state.livePlay.explored.revealedCells > revealedWithOneMarker);

  const persisted = decodeV1Scene((await getUserCloudScene(store, USER_ID, CAMPAIGN_ID, sceneKey))!);
  const persistedLayer = persisted.layers.find((layer) => layer.markerLayer)?.markerLayer;
  assert.equal(persistedLayer?.markers.length, 2);
  assert.equal(persistedLayer?.markers[0].visionEnabled, true);
  assert.equal(persisted.livePlay?.active, true);
  assert.equal(persisted.livePlay?.visionRadius, 5);
  assert.ok((persisted.livePlay?.explored?.cells.length ?? 0) > 0);

  const cleared = await applyCloudSceneOperations({
    store,
    userId: USER_ID,
    sceneKey,
    includeScene: true,
    operations: [
      { op: "update_live_play", active: false },
      { op: "update_live_play", resetExplored: true },
      { op: "remove_marker", markerId: "marker-b" },
    ],
  });
  state = cleared.scene as Awaited<ReturnType<typeof getCloudSceneState>>;
  const remainingLayer = state.layers.find((layer) => layer.type === "markers");
  assert.ok(remainingLayer && remainingLayer.type === "markers");
  assert.deepEqual(remainingLayer.markers.map((marker) => marker.id), ["marker-a"]);
  assert.equal(state.livePlay.active, false);
  assert.equal(state.livePlay.explored, null);

  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "update_live_play", visionRadius: 500 }],
    }),
    /visionRadius must be greater than 0 and at most 100/
  );
  await assert.rejects(
    () => applyCloudSceneOperations({
      store,
      userId: USER_ID,
      sceneKey,
      operations: [{ op: "add_marker", position: { x: Number.NaN, y: 1 } }],
    }),
    /finite numbers/
  );
});

test("MCP effect inputs accept every canonical effect kind and common aliases", async () => {
  const { store, sceneKey } = await seedScene();
  const polygon = [{ x: 2, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 6 }, { x: 2, y: 6 }];
  const path = [{ x: 2, y: 2 }, { x: 6, y: 2 }];
  const canonicalKinds = [
    "rain", "embers", "fireflies", "cloud", "acid-pool", "lava-pool", "ice-field",
    "creeping-vines", "underwater-caustics", "heat-shimmer", "rgb-shift", "arc-lightning", "spider-webs", "vortex", "portal", "wall-of-fire",
  ] as const;
  for (const kind of canonicalKinds) {
    const added = await addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: kind === "portal"
        ? { kind, position: { x: 4, y: 4 } }
        : kind === "wall-of-fire" || kind === "arc-lightning"
          ? { kind, vertices: path }
          : { kind, vertices: polygon },
    });
    assert.equal(added.effect.kind, kind);
  }

  const aliases: readonly (readonly [string, string])[] = [
    ["water-caustics", "underwater-caustics"],
    ["caustics", "underwater-caustics"],
    ["waterCaustics", "underwater-caustics"],
    ["water_caustics", "underwater-caustics"],
    ["lava", "lava-pool"],
    ["lava_pool", "lava-pool"],
    ["lavaPool", "lava-pool"],
    ["magma", "lava-pool"],
    ["acid", "acid-pool"],
    ["acid_pool", "acid-pool"],
    ["ice", "ice-field"],
    ["ice_field", "ice-field"],
    ["vines", "creeping-vines"],
    ["creeping_vines", "creeping-vines"],
    ["wall_of_fire", "wall-of-fire"],
    ["wallOfFire", "wall-of-fire"],
    ["fire-wall", "wall-of-fire"],
    ["firefly", "fireflies"],
    ["fire-flies", "fireflies"],
    ["snow", "rain"],
    ["snowfall", "rain"],
    ["snow-fall", "rain"],
    ["blizzard", "rain"],
    ["sleet", "rain"],
    ["freezing-rain", "rain"],
    ["hail", "rain"],
    ["hailstorm", "rain"],
    ["drizzle", "rain"],
    ["downpour", "rain"],
    ["storm", "rain"],
    ["rainfall", "rain"],
    ["precipitation", "rain"],
  ];
  for (const [kind, canonical] of aliases) {
    const added = await addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: canonical === "wall-of-fire" ? { kind, vertices: path } : { kind, vertices: polygon },
    });
    assert.equal(added.effect.kind, canonical);
    if (added.effect.kind === "lava-pool") {
      assert.equal(added.effect.crust, 0.58);
      assert.equal(added.effect.minTemperature, 400);
      assert.equal(added.effect.maxTemperature, 6000);
    }
    if (added.effect.kind === "rain" && kind === "snow") {
      assert.equal(added.effect.name, "Snow");
      assert.deepEqual(added.effect.color, { r: 235, g: 243, b: 255 });
      assert.equal(added.effect.opacity, 0.84);
      assert.equal(added.effect.density, 1.7);
      assert.equal(added.effect.speed, 1.4);
      assert.equal(added.effect.dropSize, 0.8);
    }
    if (added.effect.kind === "rain" && kind === "hail") {
      assert.equal(added.effect.name, "Hail");
      assert.equal(added.effect.speed, 15);
      assert.equal(added.effect.dropSize, 0.55);
    }
  }

  const state = await getCloudSceneState(store, USER_ID, sceneKey);
  const effectsLayer = state.layers.find((layer) => layer.type === "effects");
  assert.ok(effectsLayer && effectsLayer.type === "effects");
  assert.equal(effectsLayer.effects.length, canonicalKinds.length + aliases.length);
  await assert.rejects(
    () => addCloudSceneEffect({
      store,
      userId: USER_ID,
      sceneKey,
      effect: { kind: "lava-lamp", vertices: polygon },
    }),
    /Unsupported effect kind 'lava-lamp'/
  );
});
