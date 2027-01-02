import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, EXPLORED_CELLS_PER_GRID, freezeSceneDocument, markerPaletteColor } from "../src/engine/scene-document";
import type { FogPolygon, SceneDocument, SceneMarker } from "../src/engine/scene-document";
import { DEFAULT_DISPLAY, DEFAULT_TABLE_CAMERA } from "../src/engine/table-camera";
import { compileProjection, gridToTargetPx } from "../src/renderer/projection";
import { renderHeadlessScene } from "../scripts/render-scene";

const SIZE = [256, 144] as const;
const OPTIONS = { adapter: "auto", profile: "output", size: SIZE, time: 0 } as const;
const projection = compileProjection(
  { kind: "output", table: DEFAULT_TABLE_CAMERA, display: DEFAULT_DISPLAY },
  { width: SIZE[0], height: SIZE[1] }
);

function marker(id: string, x: number, y: number, visionEnabled = true): SceneMarker {
  return {
    id,
    name: id,
    position: { x, y },
    color: markerPaletteColor(id.length),
    visionEnabled,
  };
}

function visionScene(options: {
  readonly markers?: readonly SceneMarker[];
  readonly active?: boolean;
  readonly radius?: number;
  readonly obstruction?: FogPolygon | null;
  readonly explored?: SceneDocument["livePlay"]["explored"];
}): SceneDocument {
  const base = createSampleSceneDocument();
  const fog = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fog && fog.type === "fog");
  return freezeSceneDocument({
    ...base,
    livePlay: {
      active: options.active ?? false,
      visionRadius: options.radius ?? 4,
      ...(options.explored ? { explored: options.explored } : {}),
    },
    layers: [
      ...base.layers.filter((layer) => layer.type === "assets"),
      ...(options.obstruction
        ? [{
            ...fog,
            fogPolygons: [],
            fogClearPolygons: [],
            lightSources: [],
            obstructionPolygons: [options.obstruction],
          }]
        : []),
      {
        id: "markers-1",
        name: "Players",
        type: "markers" as const,
        visible: true,
        markers: options.markers ?? [],
      },
    ],
  });
}

function sampleAt(pixels: Uint8Array, gridX: number, gridY: number): number[] {
  const point = gridToTargetPx({ x: gridX, y: gridY }, projection);
  const x = Math.max(0, Math.min(SIZE[0] - 1, Math.floor(point.x)));
  const y = Math.max(0, Math.min(SIZE[1] - 1, Math.floor(point.y)));
  const offset = (y * SIZE[0] + x) * 4;
  return [...pixels.slice(offset, offset + 3)];
}

const brightness = (pixel: readonly number[]) => pixel.reduce((sum, channel) => sum + channel, 0);

test("markers are editor-only and never appear on player output", { timeout: 60_000 }, async () => {
  const withoutMarker = visionScene({ markers: [], active: false });
  const withMarker = visionScene({
    markers: [{ ...marker("bright", 10, 10), color: { r: 255, g: 0, b: 0 } }],
    active: false,
  });
  const [outputWithout, outputWith, editorWithout, editorWith] = await Promise.all([
    renderHeadlessScene({ ...OPTIONS, scene: withoutMarker }),
    renderHeadlessScene({ ...OPTIONS, scene: withMarker }),
    renderHeadlessScene({ ...OPTIONS, profile: "editor", scene: withoutMarker }),
    renderHeadlessScene({ ...OPTIONS, profile: "editor", scene: withMarker }),
  ]);
  assert.deepEqual(outputWith.pixels, outputWithout.pixels);
  assert.notDeepEqual(editorWith.pixels, editorWithout.pixels);
});

test("vision reveals union around contributing markers and hides the rest", { timeout: 60_000 }, async () => {
  const bare = await renderHeadlessScene({ ...OPTIONS, scene: visionScene({ markers: [], active: false }) });
  const enabled = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({
      active: true,
      radius: 4,
      markers: [marker("a", 10, 10, true), marker("b", 32, 10, true)],
    }),
  });
  const secondDisabled = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({
      active: true,
      radius: 4,
      markers: [marker("a", 10, 10, true), marker("b", 32, 10, false)],
    }),
  });
  const nearFirst = [12, 10] as const;
  const nearSecond = [30, 10] as const;
  assert.deepEqual(sampleAt(enabled.pixels, ...nearFirst), sampleAt(bare.pixels, ...nearFirst));
  assert.deepEqual(sampleAt(enabled.pixels, ...nearSecond), sampleAt(bare.pixels, ...nearSecond));
  assert.ok(brightness(sampleAt(secondDisabled.pixels, ...nearFirst)) > 10);
  assert.deepEqual(sampleAt(secondDisabled.pixels, ...nearSecond), [0, 0, 0]);
});

test("explored areas remain dimly visible outside current vision", { timeout: 60_000 }, async () => {
  const cellsPerGrid = EXPLORED_CELLS_PER_GRID;
  const originX = 24;
  const originY = 6;
  const columns = 10 * cellsPerGrid;
  const rows = 10 * cellsPerGrid;
  const cells = new Uint8Array(columns * rows).fill(255);
  const bare = await renderHeadlessScene({ ...OPTIONS, scene: visionScene({ markers: [], active: false }) });
  const explored = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({
      active: true,
      radius: 3,
      markers: [marker("a", 10, 10, true)],
      explored: { originX, originY, columns, rows, cellsPerGrid, cells },
    }),
  });
  const exploredPixel = sampleAt(explored.pixels, 28, 10);
  const barePixel = sampleAt(bare.pixels, 28, 10);
  const outsidePixel = sampleAt(explored.pixels, 20, 10);
  assert.ok(brightness(exploredPixel) > 10, `${exploredPixel} should be dimly visible`);
  assert.ok(brightness(exploredPixel) < brightness(barePixel) * 0.6, `${exploredPixel} should be dimmer than ${barePixel}`);
  assert.deepEqual(outsidePixel, [0, 0, 0]);
});

test("closed doors block sight while open doors and windows reveal beyond them", { timeout: 60_000 }, async () => {
  const wall: FogPolygon = {
    vertices: [{ x: 12, y: 0 }, { x: 12, y: 20 }],
    visibleOnTable: true,
    kind: "door",
    open: false,
  };
  const bare = await renderHeadlessScene({ ...OPTIONS, scene: visionScene({ active: false, markers: [] }) });
  const closed = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({ active: true, radius: 5, markers: [marker("a", 10, 10, true)], obstruction: wall }),
  });
  const open = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({ active: true, radius: 5, markers: [marker("a", 10, 10, true)], obstruction: { ...wall, open: true } }),
  });
  const window = await renderHeadlessScene({
    ...OPTIONS,
    scene: visionScene({ active: true, radius: 5, markers: [marker("a", 10, 10, true)], obstruction: { ...wall, kind: "window" } }),
  });
  const behind = [14, 10] as const;
  assert.deepEqual(sampleAt(closed.pixels, ...behind), [0, 0, 0]);
  assert.deepEqual(sampleAt(open.pixels, ...behind), sampleAt(bare.pixels, ...behind));
  assert.deepEqual(sampleAt(window.pixels, ...behind), sampleAt(bare.pixels, ...behind));
});
