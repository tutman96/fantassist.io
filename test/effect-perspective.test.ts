import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_DISPLAY, DEFAULT_TABLE_CAMERA, getTableBounds } from "../src/engine/table-camera";
import { compileEffectPerspective, effectPerspectiveCenter } from "../src/renderer/effect-perspective";
import { rainVanishingPoint } from "../src/renderer/effect-renderer-definitions";
import { loadSceneShaders } from "../scripts/load-scene-shaders";

test("shared effect perspective uses the physical table center", () => {
  const bounds = getTableBounds(DEFAULT_TABLE_CAMERA, DEFAULT_DISPLAY);
  const expected = [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2] as const;
  assert.deepEqual(compileEffectPerspective(DEFAULT_TABLE_CAMERA, DEFAULT_DISPLAY).centerGrid, expected);
  assert.deepEqual(effectPerspectiveCenter(DEFAULT_TABLE_CAMERA, DEFAULT_DISPLAY), expected);
  assert.deepEqual(rainVanishingPoint(DEFAULT_TABLE_CAMERA, DEFAULT_DISPLAY), expected);
});

test("depth-bearing effect shaders use the shared perspective helpers", async () => {
  const shaders = await loadSceneShaders();
  assert.match(shaders.rain.wgsl, /effect_perspective_project/);
  assert.match(shaders.embers.wgsl, /effect_perspective_project/);
  assert.match(shaders.embers.wgsl, /effect_perspective_scale/);
  assert.match(shaders.embers.wgsl, /params\.perspective_center/);
});
