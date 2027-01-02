import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { ImageAsset, SceneDocument, SceneEffect } from "../src/engine/scene-document";
import { createSceneEngine, pickSceneContextTarget, snapAssetTransformToPeers } from "../src/engine/scene-engine";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import type { V1Scene } from "../src/persistence/v1/types";

function twoAssetScene(): { readonly scene: SceneDocument; readonly first: ImageAsset; readonly second: ImageAsset } {
  const base = createSampleSceneDocument();
  const layer = base.layers.find((candidate) => candidate.type === "assets");
  assert.ok(layer && layer.type === "assets");
  const first = base.assets[0];
  const second: ImageAsset = {
    ...first,
    id: "sample/second",
    mediaId: "sample/second",
    name: "Second map",
    transform: { ...first.transform, x: 6, y: 4, width: 10, height: 8 },
  };
  const scene = freezeSceneDocument({
    ...base,
    layers: base.layers.map((candidate) => candidate.id === layer.id && candidate.type === "assets"
      ? { ...candidate, assetIds: [first.id, second.id] }
      : candidate),
    assets: [first, second],
  });
  return { scene, first, second };
}

function v1For(scene: SceneDocument): V1Scene {
  return {
    id: scene.id,
    name: scene.name,
    version: 0,
    layers: [{ assetLayer: { id: scene.layers.find((layer) => layer.type === "assets")!.id, name: "Assets", visible: true, type: 0, assets: {} } }],
  };
}

test("asset.replace swaps media in place while preserving layer order and undo history", () => {
  const { scene, first } = twoAssetScene();
  const engine = createSceneEngine(scene);
  const replacement: ImageAsset = {
    ...first,
    id: "sample/replacement",
    mediaId: "sample/replacement",
    name: first.name,
    intrinsicSize: { width: 3200, height: 1800 },
  };
  assert.deepEqual(engine.dispatch({ type: "asset.replace", assetId: first.id, asset: replacement }), {
    ok: true,
    changed: true,
    revision: 1,
  });
  let snapshot = engine.getSnapshot();
  assert.equal(snapshot.selectedAssetId, replacement.id);
  const layerAfter = snapshot.scene.layers.find((layer) => layer.type === "assets");
  assert.ok(layerAfter && layerAfter.type === "assets");
  assert.deepEqual(layerAfter.assetIds, [replacement.id, "sample/second"]);
  assert.deepEqual(snapshot.scene.assets.map((asset) => asset.id), [replacement.id, "sample/second"]);
  assert.deepEqual(snapshot.scene.assets[0].intrinsicSize, { width: 3200, height: 1800 });

  const persisted = patchV1SceneTransforms(v1For(scene), snapshot.scene, 1);
  const assets = persisted.layers[0]?.assetLayer?.assets ?? {};
  assert.deepEqual(Object.keys(assets), [replacement.id, "sample/second"]);
  assert.equal(assets[replacement.id]?.id, replacement.id);
  assert.equal(assets[first.id], undefined);
  assert.deepEqual(decodeV1Scene(encodeV1Scene(persisted)).layers[0]?.assetLayer?.assets[replacement.id]?.size, {
    width: 3200,
    height: 1800,
  });
  const projected = projectV1Scene(persisted);
  assert.deepEqual(projected.assets.map((asset) => asset.id), [replacement.id, "sample/second"]);

  assert.equal(engine.undo().ok, true);
  snapshot = engine.getSnapshot();
  assert.equal(snapshot.selectedAssetId, first.id);
  assert.deepEqual(snapshot.scene.assets.map((asset) => asset.id), [first.id, "sample/second"]);
  assert.equal(engine.redo().ok, true);
  snapshot = engine.getSnapshot();
  assert.equal(snapshot.selectedAssetId, replacement.id);
  assert.deepEqual(snapshot.scene.assets.map((asset) => asset.id), [replacement.id, "sample/second"]);

  assert.equal(engine.dispatch({ type: "asset.replace", assetId: replacement.id, asset: { ...replacement } }).ok, false);
  assert.equal(engine.dispatch({
    type: "asset.replace",
    assetId: replacement.id,
    asset: { ...replacement, id: "sample/third", layerId: "missing-layer" },
  }).ok, false);
  assert.equal(engine.dispatch({
    type: "asset.replace",
    assetId: replacement.id,
    asset: { ...replacement, id: "sample/third", intrinsicSize: { width: 0, height: 10 } },
  }).ok, false);
});

test("asset.move reorders layer stacking and persists asset order through V1", () => {
  const { scene, first, second } = twoAssetScene();
  const engine = createSceneEngine(scene);
  assert.deepEqual(engine.dispatch({ type: "asset.move", assetId: second.id, toIndex: 0 }), {
    ok: true,
    changed: true,
    revision: 1,
  });
  let snapshot = engine.getSnapshot();
  const layerAfter = snapshot.scene.layers.find((layer) => layer.type === "assets");
  assert.ok(layerAfter && layerAfter.type === "assets");
  assert.deepEqual(layerAfter.assetIds, [second.id, first.id]);
  assert.deepEqual(snapshot.scene.assets.map((asset) => asset.id), [second.id, first.id]);
  const persisted = patchV1SceneTransforms(v1For(scene), snapshot.scene, 1);
  assert.deepEqual(Object.keys(persisted.layers[0]?.assetLayer?.assets ?? {}), [second.id, first.id]);
  const roundTripped = projectV1Scene(decodeV1Scene(encodeV1Scene(persisted)));
  const roundTrippedLayer = roundTripped.layers.find((layer) => layer.type === "assets");
  assert.ok(roundTrippedLayer && roundTrippedLayer.type === "assets");
  assert.deepEqual(roundTrippedLayer.assetIds, [second.id, first.id]);

  assert.deepEqual(engine.dispatch({ type: "asset.move", assetId: second.id, toIndex: 0 }), {
    ok: true,
    changed: false,
    revision: 1,
  });
  assert.equal(engine.undo().ok, true);
  snapshot = engine.getSnapshot();
  const undoneLayer = snapshot.scene.layers.find((layer) => layer.type === "assets");
  assert.ok(undoneLayer && undoneLayer.type === "assets");
  assert.deepEqual(undoneLayer.assetIds, [first.id, second.id]);
  assert.equal(engine.redo().ok, true);
  snapshot = engine.getSnapshot();
  const redoneLayer = snapshot.scene.layers.find((layer) => layer.type === "assets");
  assert.ok(redoneLayer && redoneLayer.type === "assets");
  assert.deepEqual(redoneLayer.assetIds, [second.id, first.id]);

  assert.equal(engine.dispatch({ type: "asset.move", assetId: "missing", toIndex: 0 }).ok, false);
});


test("moving assets snaps to peer edges and centers when grid snapping is off", () => {
  const { scene, first, second } = twoAssetScene();
  const unsnapped = {
    ...first.transform,
    x: second.transform.x + second.transform.width - first.transform.width + 0.05,
    y: -20,
  };
  const snapped = snapAssetTransformToPeers(scene, first, unsnapped);
  assert.ok(snapped);
  assert.equal(snapped.transform.x + snapped.transform.width, second.transform.x + second.transform.width);
  assert.equal(snapped.transform.y, -20);
  assert.ok(Math.abs(snapped.snapPoint.x - (second.transform.x + second.transform.width - first.transform.width / 2)) < 1e-9);
  assert.equal(snapAssetTransformToPeers(scene, first, { ...first.transform, x: -40, y: -40 }), null);
});

test("context-menu picking respects layer order and picks effects, lights, polygons, and assets", () => {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer && fogLayer.type === "fog");
  const rain: SceneEffect = {
    id: "effect/rain",
    kind: "rain",
    name: "Rain",
    visible: true,
    seed: 1,
    color: { r: 166, g: 211, b: 255 },
    opacity: 0.2,
    density: 3,
    speed: 9,
    dropSize: 0.3,
    vertices: [{ x: 2, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 4 }, { x: 2, y: 4 }],
  };
  const scene = freezeSceneDocument({
    ...base,
    layers: [
      ...base.layers.map((layer) => layer.id === fogLayer.id && layer.type === "fog"
        ? {
            ...layer,
            lightSources: [{
              position: { x: 15, y: 15 },
              brightLightDistance: 2,
              dimLightDistance: 4,
              color: { r: 255, g: 255, b: 255, a: 255 },
            }],
          }
        : layer),
      { id: "sample/effects", name: "Effects", type: "effects", visible: true, effects: [rain] },
    ],
  });

  assert.deepEqual(pickSceneContextTarget(scene, { x: 3, y: 3 }, 20), {
    kind: "effect",
    selection: { layerId: "sample/effects", effectId: rain.id },
  });
  assert.deepEqual(pickSceneContextTarget(scene, { x: 10, y: 10 }, 20), {
    kind: "fog",
    selection: { layerId: fogLayer.id, collection: "clear", polygonIndex: 0 },
  });
  assert.deepEqual(pickSceneContextTarget(scene, { x: 5, y: 5 }, 20), {
    kind: "fog",
    selection: { layerId: fogLayer.id, collection: "fog", polygonIndex: 0 },
  });
  assert.deepEqual(pickSceneContextTarget(scene, { x: 30, y: 15 }, 20), {
    kind: "asset",
    assetId: base.assets[0].id,
  });
  assert.deepEqual(pickSceneContextTarget(scene, { x: 15.05, y: 15.05 }, 20), {
    kind: "light",
    selection: { layerId: fogLayer.id, lightIndex: 0 },
  });

  const hiddenEffects = freezeSceneDocument({
    ...scene,
    layers: scene.layers.map((layer) => layer.type === "effects" ? { ...layer, visible: false } : layer),
  });
  assert.deepEqual(pickSceneContextTarget(hiddenEffects, { x: 3, y: 3 }, 20), {
    kind: "fog",
    selection: { layerId: fogLayer.id, collection: "fog", polygonIndex: 0 },
  });
});
