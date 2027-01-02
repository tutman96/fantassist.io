import assert from "node:assert/strict";
import test from "node:test";

import {
  EXPLORED_CELLS_PER_GRID,
  createSampleSceneDocument,
  freezeSceneDocument,
  markerPaletteColor,
} from "../src/engine/scene-document";
import type { SceneDocument, SceneMarker } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import type { V1Scene } from "../src/persistence/v1/types";

const DOOR_ID = "door-1";
const MARKER_A = "marker-a";
const MARKER_B = "marker-b";

function marker(id: string, name: string, x: number, y: number, visionEnabled = true): SceneMarker {
  return {
    id,
    name,
    position: { x, y },
    color: markerPaletteColor(id === MARKER_A ? 0 : 1),
    visionEnabled,
  };
}

function visionScene(options: {
  readonly markers: readonly SceneMarker[];
  readonly doorKind?: "wall" | "door" | "window" | "portcullis";
  readonly doorOpen?: boolean;
  readonly layerVisible?: boolean;
  readonly active?: boolean;
  readonly radius?: number;
}): SceneDocument {
  const base = createSampleSceneDocument();
  const fog = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  return freezeSceneDocument({
    ...base,
    livePlay: { active: options.active ?? false, visionRadius: options.radius ?? 4 },
    layers: [
      ...base.layers.map((layer) => layer.id === fog.id && layer.type === "fog" ? {
        ...layer,
        fogPolygons: [],
        fogClearPolygons: [],
        lightSources: [],
        obstructionPolygons: [{
          id: DOOR_ID,
          name: "East door",
          vertices: [{ x: 5, y: 0 }, { x: 5, y: 10 }],
          visibleOnTable: true,
          kind: options.doorKind ?? "door",
          open: options.doorOpen ?? false,
        }],
      } : layer),
      {
        id: "markers-1",
        name: "Players",
        type: "markers" as const,
        visible: options.layerVisible ?? true,
        markers: options.markers,
      },
    ],
  });
}

function isRevealed(scene: SceneDocument, x: number, y: number): boolean {
  const explored = scene.livePlay.explored;
  if (!explored) return false;
  const cellsPerGrid = explored.cellsPerGrid;
  const cellX = Math.floor(x * cellsPerGrid);
  const cellY = Math.floor(y * cellsPerGrid);
  const localX = cellX - explored.originX * cellsPerGrid;
  const localY = cellY - explored.originY * cellsPerGrid;
  if (localX < 0 || localY < 0 || localX >= explored.columns || localY >= explored.rows) return false;
  return explored.cells[localY * explored.columns + localX] === 255;
}

test("marker layer commands insert, update, toggle vision, undo, redo, and remove", () => {
  const engine = createSceneEngine();
  const layerInsert = engine.dispatch({
    type: "layer.insert",
    layer: { id: "markers-1", name: "Players", type: "markers", visible: true, markers: [] },
  });
  assert.equal(layerInsert.ok, true);
  const insertedMarker = marker(MARKER_A, "Aria", 4.5, 6.5);
  const inserted = engine.dispatch({ type: "marker.insert", layerId: "markers-1", marker: insertedMarker });
  assert.deepEqual(inserted, { ok: true, changed: true, revision: 2 });
  assert.deepEqual(engine.getSnapshot().selectedMarker, { layerId: "markers-1", markerIndex: 0 });
  const layer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === "markers-1");
  assert.ok(layer && layer.type === "markers");
  assert.deepEqual(layer.markers[0], insertedMarker);

  const moved = { ...insertedMarker, name: "Aria the Bold", position: { x: 8.5, y: 7.5 }, visionEnabled: false };
  const updated = engine.dispatch({ type: "marker.update", layerId: "markers-1", markerIndex: 0, marker: moved });
  assert.equal(updated.ok, true);
  assert.equal(engine.getSnapshot().scene.version, 3);
  assert.equal(engine.undo().ok, true);
  const undone = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === "markers-1");
  assert.ok(undone && undone.type === "markers");
  assert.deepEqual(undone.markers[0], insertedMarker);
  assert.equal(engine.redo().ok, true);
  const redone = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === "markers-1");
  assert.ok(redone && redone.type === "markers");
  assert.deepEqual(redone.markers[0], moved);

  assert.equal(engine.dispatch({ type: "marker.update", layerId: "markers-1", markerIndex: 0, marker: { ...moved, id: "changed" } }).ok, false);
  assert.equal(engine.dispatch({ type: "marker.update", layerId: "markers-1", markerIndex: 0, marker: { ...moved, color: { r: 300, g: 0, b: 0 } } }).ok, false);
  assert.equal(engine.dispatch({ type: "marker.insert", layerId: "markers-1", marker: insertedMarker }).ok, false);

  assert.equal(engine.dispatch({ type: "marker.remove", layerId: "markers-1", markerIndex: 0 }).ok, true);
  assert.equal(engine.getSnapshot().selectedMarker, null);
  assert.equal(engine.undo().ok, true);
  const restored = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === "markers-1");
  assert.ok(restored && restored.type === "markers");
  assert.equal(restored.markers.length, 1);
});

test("contributing markers reveal union vision and respect doors, windows, and layer visibility", () => {
  const engine = createSceneEngine(visionScene({
    markers: [
      marker(MARKER_A, "Aria", 3, 5, true),
      marker(MARKER_B, "Borin", 12, 5, false),
    ],
  }));
  assert.equal(engine.dispatch({ type: "scene.livePlay.update", livePlay: { active: true, visionRadius: 4 } }).ok, true);
  let scene = engine.getCommittedSnapshot().scene;
  assert.equal(isRevealed(scene, 3.25, 5.25), true);
  assert.ok(scene.livePlay.explored && [...scene.livePlay.explored.cells].some((value) => value > 0 && value < 255), "revealed boundaries should carry antialiased coverage");
  assert.equal(isRevealed(scene, 6.25, 5.25), false, "closed door blocks sight beyond it");
  assert.equal(isRevealed(scene, 12.25, 5.25), false, "vision-disabled marker does not reveal");

  const fogLayer = scene.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer && fogLayer.type === "fog");
  assert.equal(engine.dispatch({
    type: "fog.polygon.update",
    layerId: fogLayer.id,
    collection: "wall",
    polygonIndex: 0,
    polygon: { ...fogLayer.obstructionPolygons[0], open: true },
  }).ok, true);
  scene = engine.getCommittedSnapshot().scene;
  assert.equal(isRevealed(scene, 6.25, 5.25), true, "open door reveals the room beyond");

  const markerLayer = scene.layers.find((layer) => layer.type === "markers");
  assert.ok(markerLayer && markerLayer.type === "markers");
  assert.equal(engine.dispatch({
    type: "marker.update",
    layerId: markerLayer.id,
    markerIndex: 1,
    marker: { ...markerLayer.markers[1], visionEnabled: true },
  }).ok, true);
  scene = engine.getCommittedSnapshot().scene;
  assert.equal(isRevealed(scene, 12.25, 5.25), true, "enabling a marker reveals from its position");

  const rebuilt = createSceneEngine(visionScene({
    markers: [marker(MARKER_A, "Aria", 3, 5, true)],
    doorKind: "window",
    radius: 4,
  }));
  assert.equal(rebuilt.dispatch({ type: "scene.livePlay.update", livePlay: { active: true, visionRadius: 4 } }).ok, true);
  const windowScene = rebuilt.getCommittedSnapshot().scene;
  assert.equal(isRevealed(windowScene, 6.25, 5.25), true, "window transmits sight");

  const hiddenEngine = createSceneEngine(visionScene({
    markers: [marker(MARKER_A, "Aria", 3, 5, true)],
    doorKind: "wall",
    layerVisible: false,
    active: true,
    radius: 4,
  }));
  hiddenEngine.dispatch({ type: "marker.update", layerId: "markers-1", markerIndex: 0, marker: { ...marker(MARKER_A, "Aria", 3, 5, true), name: "Aria II" } });
  assert.equal(isRevealed(hiddenEngine.getCommittedSnapshot().scene, 3.25, 5.25), false);
});

test("moving markers preserves explored areas, expands the mask, and commits previews once", () => {
  const engine = createSceneEngine(visionScene({
    markers: [marker(MARKER_A, "Aria", 3, 5, true)],
    radius: 3,
  }));
  engine.dispatch({ type: "scene.livePlay.update", livePlay: { active: true, visionRadius: 3 } });
  let scene = engine.getCommittedSnapshot().scene;
  const initialExplored = scene.livePlay.explored;
  assert.ok(initialExplored);
  assert.equal(initialExplored.cellsPerGrid, EXPLORED_CELLS_PER_GRID);
  assert.equal(isRevealed(scene, 3.25, 5.25), true);

  const markerNow = scene.layers.find((layer) => layer.type === "markers")?.markers[0];
  assert.ok(markerNow);
  const token = engine.beginPreview({
    type: "marker.update",
    layerId: "markers-1",
    markerIndex: 0,
    marker: { ...markerNow, position: { x: 20.5, y: 10.5 } },
  });
  const previewScene = engine.getSnapshot().scene;
  assert.equal(isRevealed(previewScene, 20.25, 10.25), false, "preview does not persist exploration");
  assert.equal(engine.getSnapshot().revision, scene.version);
  assert.equal(engine.commitPreview(token).ok, true);
  scene = engine.getCommittedSnapshot().scene;
  assert.equal(isRevealed(scene, 3.25, 5.25), true, "old explored area is retained");
  assert.equal(isRevealed(scene, 20.25, 10.25), true, "new area around moved marker is revealed");
  assert.ok(scene.livePlay.explored);
  assert.ok(scene.livePlay.explored.columns > initialExplored.columns || scene.livePlay.explored.originX !== initialExplored.originX);
});

test("legacy explored masks decode at their original resolution and upgrade when revealed", () => {
  const base = visionScene({
    markers: [marker(MARKER_A, "Aria", 2, 2, true)],
    radius: 1,
  });
  const legacyCells = new Uint8Array(8 * 8).fill(255);
  const legacyScene = freezeSceneDocument({
    ...base,
    livePlay: {
      active: true,
      visionRadius: 1,
      explored: {
        originX: 0,
        originY: 0,
        columns: 8,
        rows: 8,
        cells: legacyCells,
      },
    },
  });
  const legacyMask = legacyScene.livePlay.explored;
  assert.ok(legacyMask);
  assert.equal(legacyMask.cellsPerGrid, EXPLORED_CELLS_PER_GRID, "legacy masks are upsampled to the current resolution on load");
  assert.equal(legacyMask.columns, 16);

  const persistedLegacy: V1Scene = {
    id: legacyScene.id,
    name: legacyScene.name,
    version: 1,
    layers: [],
    livePlay: {
      active: true,
      explored: {
        originX: 0,
        originY: 0,
        columns: 8,
        rows: 8,
        cells: legacyCells,
      },
    },
  };
  const decodedLegacy = decodeV1Scene(encodeV1Scene(persistedLegacy));
  assert.equal(decodedLegacy.livePlay?.explored?.cellsPerGrid, undefined);
  const projectedLegacy = projectV1Scene(decodedLegacy);
  assert.equal(projectedLegacy.livePlay.explored?.cellsPerGrid, EXPLORED_CELLS_PER_GRID);

  const upgradedPersisted = patchV1SceneTransforms(persistedLegacy, legacyScene, 2);
  assert.equal(upgradedPersisted.livePlay?.explored?.cellsPerGrid, EXPLORED_CELLS_PER_GRID);
  const decodedNewResolution = decodeV1Scene(encodeV1Scene({
    ...persistedLegacy,
    livePlay: {
      active: true,
      explored: {
        originX: 0,
        originY: 0,
        columns: 4,
        rows: 4,
        cellsPerGrid: EXPLORED_CELLS_PER_GRID,
        cells: new Uint8Array(16).fill(255),
      },
    },
  }));
  assert.equal(decodedNewResolution.livePlay?.explored?.cellsPerGrid, EXPLORED_CELLS_PER_GRID);
  assert.equal(projectV1Scene(decodedNewResolution).livePlay.explored?.cellsPerGrid, EXPLORED_CELLS_PER_GRID);

  const engine = createSceneEngine(legacyScene);
  const markerLayer = legacyScene.layers.find((layer) => layer.type === "markers");
  assert.ok(markerLayer && markerLayer.type === "markers");
  assert.equal(engine.dispatch({
    type: "marker.update",
    layerId: markerLayer.id,
    markerIndex: 0,
    marker: { ...markerLayer.markers[0], name: "Aria II" },
  }).ok, true);
  const upgraded = engine.getCommittedSnapshot().scene.livePlay.explored;
  assert.ok(upgraded);
  assert.equal(upgraded.cellsPerGrid, EXPLORED_CELLS_PER_GRID);
  assert.equal(upgraded.columns, 16);
  assert.equal(upgraded.rows, 16);
  assert.equal(isRevealed(engine.getCommittedSnapshot().scene, 0.25, 0.25), true);
  assert.equal(isRevealed(engine.getCommittedSnapshot().scene, 3.5, 3.5), true);
  assert.ok([...upgraded.cells].some((value) => value > 0 && value < 255), "upsampling should preserve antialiased boundary coverage");
});

test("marker layers and live-play vision round-trip through the V1 proto and adapter", () => {
  const base = createSampleSceneDocument();
  const scene: SceneDocument = freezeSceneDocument({
    ...base,
    livePlay: { active: true, visionRadius: 9 },
    layers: [
      ...base.layers,
      {
        id: "markers-1",
        name: "Players",
        type: "markers",
        visible: true,
        markers: [
          marker(MARKER_A, "Aria", 4.5, 6.5, true),
          { ...marker(MARKER_B, "Borin", 7.5, 8.5, false), color: { r: 1, g: 2, b: 3 } },
        ],
      },
    ],
  });
  const v1: V1Scene = {
    id: scene.id,
    name: scene.name,
    version: 0,
    layers: [{
      markerLayer: { id: "markers-1", name: "Players", visible: true, type: 4, markers: [] },
    }],
  };
  const patched = patchV1SceneTransforms(v1, scene, 1);
  const decoded = decodeV1Scene(encodeV1Scene(patched));
  const markerLayer = decoded.layers.find((layer) => layer.markerLayer)?.markerLayer;
  assert.ok(markerLayer);
  assert.deepEqual(markerLayer.markers, [
    { id: MARKER_A, name: "Aria", position: { x: 4.5, y: 6.5 }, color: markerPaletteColor(0), visionEnabled: true },
    { id: MARKER_B, name: "Borin", position: { x: 7.5, y: 8.5 }, color: { r: 1, g: 2, b: 3 }, visionEnabled: false },
  ]);
  assert.equal(decoded.livePlay?.active, true);
  assert.equal(decoded.livePlay?.visionRadius, 9);

  const projected = projectV1Scene(decoded);
  const projectedLayer = projected.layers.find((layer) => layer.type === "markers");
  assert.ok(projectedLayer && projectedLayer.type === "markers");
  assert.deepEqual(projectedLayer.markers, [
    { id: MARKER_A, name: "Aria", position: { x: 4.5, y: 6.5 }, color: markerPaletteColor(0), visionEnabled: true },
    { id: MARKER_B, name: "Borin", position: { x: 7.5, y: 8.5 }, color: { r: 1, g: 2, b: 3 }, visionEnabled: false },
  ]);
  const legacyMarkerLayer = projectV1Scene({
    ...decoded,
    layers: decoded.layers.map((layer) => layer.markerLayer ? {
      markerLayer: {
        ...layer.markerLayer,
        markers: [{ id: "legacy", position: { x: 1, y: 2 } }],
      },
    } : layer),
  }).layers.find((layer) => layer.type === "markers");
  assert.ok(legacyMarkerLayer && legacyMarkerLayer.type === "markers");
  assert.equal(legacyMarkerLayer.markers[0].name, "Player 1");
  assert.equal(legacyMarkerLayer.markers[0].visionEnabled, true);
  assert.deepEqual(legacyMarkerLayer.markers[0].color, markerPaletteColor(0));
});
