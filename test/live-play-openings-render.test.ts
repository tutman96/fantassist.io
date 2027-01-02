import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import type { FogPolygon } from "../src/engine/scene-document";
import { renderHeadlessScene } from "../scripts/render-scene";

function sceneWithOpening(obstruction: FogPolygon | null) {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer && fogLayer.type === "fog");
  return freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: [],
      fogClearPolygons: [],
      lightSources: [{
        position: { x: 10, y: 10 },
        brightLightDistance: 3,
        dimLightDistance: 12,
        color: { r: 255, g: 160, b: 80, a: 255 },
      }],
      obstructionPolygons: obstruction ? [obstruction] : [],
    } : layer),
  });
}

test("closed doors cast shadows while open doors and windows pass light", { timeout: 60_000 }, async () => {
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const wall: FogPolygon = { vertices: [{ x: 12, y: 0 }, { x: 12, y: 20 }], visibleOnTable: true, kind: "wall" };
  const closedDoor: FogPolygon = { ...wall, kind: "door", open: false };
  const openDoor: FogPolygon = { ...wall, kind: "door", open: true };
  const openPortcullis: FogPolygon = { ...wall, kind: "portcullis", open: true };
  const windowOpening: FogPolygon = { ...wall, kind: "window" };
  const [bare, wallOnly, closed, open, openGate, window] = await Promise.all([
    renderHeadlessScene({ ...options, scene: sceneWithOpening(null) }),
    renderHeadlessScene({ ...options, scene: sceneWithOpening(wall) }),
    renderHeadlessScene({ ...options, scene: sceneWithOpening(closedDoor) }),
    renderHeadlessScene({ ...options, scene: sceneWithOpening(openDoor) }),
    renderHeadlessScene({ ...options, scene: sceneWithOpening(openPortcullis) }),
    renderHeadlessScene({ ...options, scene: sceneWithOpening(windowOpening) }),
  ]);
  const sample = (pixels: Uint8Array) => [...pixels.slice((65 * 256 + 98) * 4, (65 * 256 + 98) * 4 + 3)];
  const brightness = (pixels: Uint8Array) => sample(pixels).reduce((sum, channel) => sum + channel, 0);
  assert.ok(brightness(bare.pixels) > brightness(wallOnly.pixels) + 20, "wall should cast a shadow behind itself");
  assert.deepEqual(sample(closed.pixels), sample(wallOnly.pixels));
  assert.equal(brightness(open.pixels), brightness(bare.pixels), "open door should let the same light through as no obstruction");
  assert.equal(brightness(openGate.pixels), brightness(bare.pixels), "open portcullis should pass light");
  assert.equal(brightness(window.pixels), brightness(bare.pixels), "window should transmit light");
});
