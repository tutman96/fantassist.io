import assert from "node:assert/strict";
import test from "node:test";

import { createSampleSceneDocument, DEFAULT_SCENE_ENVIRONMENT } from "../src/engine/scene-document";
import type { SceneEnvironment } from "../src/engine/scene-document";
import { createSceneEngine } from "../src/engine/scene-engine";

const customEnvironment: SceneEnvironment = {
  grid: { color: { r: 255, g: 120, b: 0 }, opacity: 0.5 },
  ambient: { color: { r: 180, g: 210, b: 255 }, intensity: 0.2 },
};

test("scene environment defaults match the previous renderer constants", () => {
  const engine = createSceneEngine();
  assert.deepEqual(engine.getSnapshot().scene.environment, DEFAULT_SCENE_ENVIRONMENT);
  assert.deepEqual(createSampleSceneDocument().environment, DEFAULT_SCENE_ENVIRONMENT);
  assert.equal(DEFAULT_SCENE_ENVIRONMENT.grid.color, null);
  assert.equal(DEFAULT_SCENE_ENVIRONMENT.grid.opacity, 0.3);
  assert.deepEqual(DEFAULT_SCENE_ENVIRONMENT.ambient.color, { r: 255, g: 255, b: 255 });
  assert.equal(DEFAULT_SCENE_ENVIRONMENT.ambient.intensity, 0.06);
});

test("scene environment previews, commits one history entry, and undoes and redoes", () => {
  const engine = createSceneEngine();
  const token = engine.beginPreview({ type: "scene.environment.update", environment: customEnvironment });
  assert.equal(engine.getSnapshot().revision, 0);
  assert.equal(engine.getSnapshot().previewActive, true);
  assert.equal(engine.getSnapshot().invalidation, "editor");
  assert.deepEqual(engine.getSnapshot().scene.environment, customEnvironment);
  assert.deepEqual(engine.getCommittedSnapshot().scene.environment, DEFAULT_SCENE_ENVIRONMENT);

  const updated = {
    ...customEnvironment,
    grid: { ...customEnvironment.grid, opacity: 0 },
  };
  engine.updatePreview(token, { type: "scene.environment.update", environment: updated });
  assert.deepEqual(engine.getSnapshot().scene.environment, updated);
  assert.equal(engine.getSnapshot().revision, 0);

  assert.deepEqual(engine.commitPreview(token), { ok: true, changed: true, revision: 1 });
  assert.equal(engine.getSnapshot().previewActive, false);
  assert.equal(engine.getSnapshot().invalidation, "all");
  assert.equal(engine.getSnapshot().scene.version, 1);
  assert.deepEqual(engine.getCommittedSnapshot().scene.environment, updated);

  assert.deepEqual(engine.undo(), { ok: true, changed: true, revision: 2 });
  assert.deepEqual(engine.getSnapshot().scene.environment, DEFAULT_SCENE_ENVIRONMENT);
  assert.deepEqual(engine.redo(), { ok: true, changed: true, revision: 3 });
  assert.deepEqual(engine.getSnapshot().scene.environment, updated);
});

test("canceling an environment preview restores the committed environment", () => {
  const engine = createSceneEngine();
  const token = engine.beginPreview({ type: "scene.environment.update", environment: customEnvironment });
  engine.updatePreview(token, {
    type: "scene.environment.update",
    environment: { ...customEnvironment, ambient: { ...customEnvironment.ambient, intensity: 0 } },
  });
  engine.cancelPreview(token);
  assert.deepEqual(engine.getSnapshot().scene.environment, DEFAULT_SCENE_ENVIRONMENT);
  assert.equal(engine.getSnapshot().revision, 0);
});

test("scene environment commands reject invalid values and ignore no-op updates", () => {
  const engine = createSceneEngine();
  const invalid = [
    { ...customEnvironment, grid: { ...customEnvironment.grid, opacity: 1.5 } },
    { ...customEnvironment, grid: { ...customEnvironment.grid, opacity: -0.1 } },
    { ...customEnvironment, grid: { ...customEnvironment.grid, color: { r: 256, g: 0, b: 0 } } },
    { ...customEnvironment, grid: { ...customEnvironment.grid, color: { r: 1.5, g: 0, b: 0 } } },
    { ...customEnvironment, ambient: { ...customEnvironment.ambient, intensity: Number.NaN } },
    { ...customEnvironment, ambient: { ...customEnvironment.ambient, color: { r: -1, g: 0, b: 0 } } },
  ];
  for (const environment of invalid) {
    const result = engine.dispatch({ type: "scene.environment.update", environment });
    assert.equal(result.ok, false);
    assert.equal(result.revision, 0);
    assert.throws(() => engine.beginPreview({ type: "scene.environment.update", environment }));
  }
  assert.deepEqual(
    engine.dispatch({ type: "scene.environment.update", environment: DEFAULT_SCENE_ENVIRONMENT }),
    { ok: true, changed: false, revision: 0 }
  );
  assert.equal(engine.getSnapshot().canUndo, false);
});
