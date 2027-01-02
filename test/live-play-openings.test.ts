import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { FogPolygon } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";
import { obstructionGuideColor, obstructionGuideGroup, outlineWallPolygons, wallSegmentVertices } from "../src/renderer/fog-geometry";
import { decodeV1Scene, encodeV1Scene } from "../src/persistence/v1/scene-codec";
import { patchV1SceneTransforms, projectV1Scene } from "../src/persistence/v1/scene-adapter";
import type { V1Scene } from "../src/persistence/v1/types";

function wallPolygon(overrides: Partial<FogPolygon> = {}): FogPolygon {
  return {
    vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }],
    visibleOnTable: true,
    ...overrides,
  };
}

test("opening kinds only occlude lighting when closed and light-blocking", () => {
  const polygons: FogPolygon[] = [
    wallPolygon({ kind: "wall" }),
    wallPolygon({ kind: "door" }),
    wallPolygon({ kind: "door", open: true }),
    wallPolygon({ kind: "portcullis" }),
    wallPolygon({ kind: "portcullis", open: true }),
    wallPolygon({ kind: "window" }),
    wallPolygon({ kind: "wall", visibleOnTable: false }),
  ];
  assert.equal(wallSegmentVertices(polygons).length / 4, 3);
  assert.equal(outlineWallPolygons(polygons)?.length, polys(polygons) * 4);
  assert.equal(obstructionGuideGroup("wall", false), "wall");
  assert.equal(obstructionGuideGroup("window", false), "window");
  assert.equal(obstructionGuideGroup("door", false), "closed-opening");
  assert.equal(obstructionGuideGroup("door", true), "open-opening");
  assert.equal(obstructionGuideGroup("portcullis", true), "open-opening");
  assert.notDeepEqual(obstructionGuideColor("closed-opening"), obstructionGuideColor("open-opening"));

  function polys(list: readonly FogPolygon[]): number {
    return list.reduce((count, polygon) => count + polygon.vertices.length - 1, 0);
  }
});

test("doors validate, toggle through engine history, and increment scene version", () => {
  const engine = createSceneEngine();
  const fog = engine.getSnapshot().scene.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  const door: FogPolygon = {
    vertices: [{ x: 1, y: 2 }, { x: 3, y: 2 }],
    visibleOnTable: true,
    kind: "door",
    open: false,
  };
  const inserted = engine.dispatch({ type: "fog.polygon.insert", layerId: fog.id, collection: "wall", polygon: door });
  assert.equal(inserted.ok, true);
  assert.equal(inserted.changed, true);
  assert.equal(engine.getSnapshot().scene.version, 1);
  const layer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === fog.id);
  assert.ok(layer && layer.type === "fog");
  assert.deepEqual(layer.obstructionPolygons[0], door);

  const opened = engine.dispatch({
    type: "fog.polygon.update",
    layerId: fog.id,
    collection: "wall",
    polygonIndex: 0,
    polygon: { ...door, open: true },
  });
  assert.deepEqual(opened, { ok: true, changed: true, revision: 2 });
  const openedLayer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === fog.id);
  assert.ok(openedLayer && openedLayer.type === "fog");
  assert.equal(openedLayer.obstructionPolygons[0].open, true);

  assert.equal(engine.undo().ok, true);
  const closedLayer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === fog.id);
  assert.ok(closedLayer && closedLayer.type === "fog");
  assert.equal(closedLayer.obstructionPolygons[0].open, false);
  assert.equal(engine.redo().ok, true);
  const redoLayer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === fog.id);
  assert.ok(redoLayer && redoLayer.type === "fog");
  assert.equal(redoLayer.obstructionPolygons[0].open, true);

  const kindChanged = engine.dispatch({
    type: "fog.polygon.update",
    layerId: fog.id,
    collection: "wall",
    polygonIndex: 0,
    polygon: { ...door, kind: "window", open: undefined },
  });
  assert.equal(kindChanged.ok, true);
  assert.equal(kindChanged.changed, true);
  const windowLayer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === fog.id);
  assert.ok(windowLayer && windowLayer.type === "fog");
  assert.equal(windowLayer.obstructionPolygons[0].kind, "window");
});

test("opening validation rejects open windows and walls and kind fields on fog polygons", () => {
  const engine = createSceneEngine();
  const fog = engine.getSnapshot().scene.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  for (const polygon of [
    { ...wallPolygon(), kind: "wall" as const, open: true },
    { ...wallPolygon(), kind: "window" as const, open: true },
    { ...wallPolygon(), kind: "hatch" as unknown as "door" },
  ]) {
    const result = engine.dispatch({ type: "fog.polygon.insert", layerId: fog.id, collection: "wall", polygon });
    assert.equal(result.ok, false);
    assert.equal(result.revision, 0);
  }
  const fogResult = engine.dispatch({
    type: "fog.polygon.insert",
    layerId: fog.id,
    collection: "fog",
    polygon: {
      vertices: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }],
      visibleOnTable: true,
      kind: "door",
    },
  });
  assert.equal(fogResult.ok, false);
  assert.match(fogResult.error, /Only walls support/);
});

test("opening kinds and open state round-trip through the V1 proto and adapter", () => {
  const base = createSampleSceneDocument();
  const fog = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  const scene = freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fog.id && layer.type === "fog" ? {
      ...layer,
      obstructionPolygons: [
        wallPolygon({ id: "wall-1", name: "Stone wall", kind: "wall" }),
        wallPolygon({ id: "door-1", kind: "door", open: true }),
        wallPolygon({ id: "window-1", kind: "window" }),
        wallPolygon({ id: "gate-1", kind: "portcullis", open: false }),
      ],
    } : layer),
  });
  const v1 = patchV1SceneTransforms({
    id: scene.id,
    name: scene.name,
    version: 0,
    layers: [{
      fogLayer: {
        id: fog.id,
        name: fog.name,
        visible: true,
        type: 1,
        lightSources: [],
        fogPolygons: [],
        fogClearPolygons: [],
        obstructionPolygons: [],
      },
    }],
  }, scene, 1);
  const decoded = decodeV1Scene(encodeV1Scene(v1));
  const decodedFog = decoded.layers.find((layer) => layer.fogLayer)?.fogLayer;
  assert.ok(decodedFog);
  const walls = decodedFog.obstructionPolygons;
  assert.deepEqual(walls.map((wall) => wall.obstructionKind), [undefined, 1, 2, 3]);
  assert.deepEqual(walls.map((wall) => wall.open), [undefined, true, undefined, undefined]);

  const projected = projectV1Scene(decoded);
  const projectedFog = projected.layers.find((layer) => layer.type === "fog");
  assert.ok(projectedFog && projectedFog.type === "fog");
  assert.deepEqual(projectedFog.obstructionPolygons.map((wall) => [wall.kind, wall.open]), [
    [undefined, undefined],
    ["door", true],
    ["window", undefined],
    ["portcullis", undefined],
  ]);

  const legacy: V1Scene = {
    ...decoded,
    layers: decoded.layers.map((layer) => layer.fogLayer ? {
      fogLayer: {
        ...layer.fogLayer,
        obstructionPolygons: layer.fogLayer.obstructionPolygons.map((wall) => {
          const rest: { [key: string]: unknown } = { ...wall };
          delete rest.obstructionKind;
          delete rest.open;
          return rest as unknown as typeof wall;
        }),
      },
    } : layer),
  };
  const legacyProjected = projectV1Scene(legacy).layers.find((layer) => layer.type === "fog");
  assert.ok(legacyProjected && legacyProjected.type === "fog");
  assert.ok(legacyProjected.obstructionPolygons.every((wall) => wall.kind === undefined && wall.open === undefined));
});
