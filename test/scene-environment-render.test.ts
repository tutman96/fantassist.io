import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, DEFAULT_SCENE_ENVIRONMENT, freezeSceneDocument } from "../src/engine/scene-document";
import type { SceneEnvironment } from "../src/engine/scene-document";
import { renderHeadlessScene } from "../scripts/render-scene";

function sceneWithEnvironment(environment: SceneEnvironment) {
  const base = createSampleSceneDocument();
  return freezeSceneDocument({
    ...base,
    environment,
    layers: base.layers.filter((layer) => layer.type === "assets"),
  });
}

function litSceneWithEnvironment(environment: SceneEnvironment) {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer && fogLayer.type === "fog");
  return freezeSceneDocument({
    ...base,
    environment,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: [],
      fogClearPolygons: [],
      obstructionPolygons: [],
      lightSources: [{
        position: { x: 10, y: 10 },
        brightLightDistance: 3,
        dimLightDistance: 12,
        color: { r: 255, g: 80, b: 40, a: 255 },
      }],
    } : layer),
  });
}

test("custom grid color and opacity tint rendered grid lines", { timeout: 60_000 }, async () => {
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0, showGrid: true } as const;
  const auto = await renderHeadlessScene({ ...options, scene: sceneWithEnvironment(DEFAULT_SCENE_ENVIRONMENT) });
  const green = await renderHeadlessScene({
    ...options,
    scene: sceneWithEnvironment({
      ...DEFAULT_SCENE_ENVIRONMENT,
      grid: { color: { r: 0, g: 255, b: 0 }, opacity: 1 },
    }),
  });
  const hidden = await renderHeadlessScene({
    ...options,
    scene: sceneWithEnvironment({
      ...DEFAULT_SCENE_ENVIRONMENT,
      grid: { color: { r: 0, g: 255, b: 0 }, opacity: 0 },
    }),
  });
  const greenPixels = (pixels: Uint8Array) => {
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 1]! > 180 && pixels[index]! < 90 && pixels[index + 2]! < 90) count += 1;
    }
    return count;
  };
  assert.equal(greenPixels(auto.pixels), 0);
  assert.ok(greenPixels(green.pixels) > 50, "custom green grid should produce many green line pixels");
  assert.equal(greenPixels(hidden.pixels), 0);
  assert.notDeepEqual(hidden.pixels, green.pixels);
});

test("ambient light intensity and color grade unlit areas only when lights are present", { timeout: 60_000 }, async () => {
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const sample = (pixels: Uint8Array, x: number, y: number) => [...pixels.slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 3)];
  const dark = await renderHeadlessScene({
    ...options,
    scene: litSceneWithEnvironment({
      ...DEFAULT_SCENE_ENVIRONMENT,
      ambient: { color: { r: 255, g: 255, b: 255 }, intensity: 0 },
    }),
  });
  const bright = await renderHeadlessScene({
    ...options,
    scene: litSceneWithEnvironment({
      ...DEFAULT_SCENE_ENVIRONMENT,
      ambient: { color: { r: 255, g: 255, b: 255 }, intensity: 0.3 },
    }),
  });
  const red = await renderHeadlessScene({
    ...options,
    scene: litSceneWithEnvironment({
      ...DEFAULT_SCENE_ENVIRONMENT,
      ambient: { color: { r: 255, g: 0, b: 0 }, intensity: 0.3 },
    }),
  });
  const unlitDark = sample(dark.pixels, 193, 65);
  const unlitBright = sample(bright.pixels, 193, 65);
  const unlitRed = sample(red.pixels, 193, 65);
  assert.ok(unlitDark.reduce((sum, channel) => sum + channel, 0) < 3, `${unlitDark} should be black with zero ambient`);
  assert.ok(
    unlitBright.reduce((sum, channel) => sum + channel, 0) > unlitDark.reduce((sum, channel) => sum + channel, 0) + 20,
    `${unlitBright} should be brighter than ${unlitDark}`,
  );
  assert.ok(unlitRed[0] > unlitRed[1] + 5 && unlitRed[0] > unlitRed[2] + 5, `${unlitRed} should carry red ambient tint`);

  const noLights = freezeSceneDocument({
    ...createSampleSceneDocument(),
    environment: { grid: DEFAULT_SCENE_ENVIRONMENT.grid, ambient: { color: { r: 255, g: 0, b: 0 }, intensity: 0 } },
    layers: createSampleSceneDocument().layers.filter((layer) => layer.type === "assets"),
  });
  const unlitScene = await renderHeadlessScene({ ...options, scene: noLights });
  assert.ok(sample(unlitScene.pixels, 193, 65).reduce((sum, channel) => sum + channel, 0) > 30);
});
