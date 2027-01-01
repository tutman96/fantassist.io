import { normalizeSceneEnvironment } from "@/engine/scene-document";
import type { SceneEnvironment } from "@/engine/scene-document";
import type { V1SceneEnvironment } from "./types";

/**
 * Converts persisted V1 scene environment fields into the domain model, applying current
 * defaults for absent optional fields so scenes written before the environment field existed
 * keep their original look (auto-contrast grid, 30% grid opacity, 6% white ambient light).
 */
export function projectSceneEnvironment(environment: V1SceneEnvironment | undefined): SceneEnvironment {
  const grid = environment?.grid;
  const ambient = environment?.ambient;
  return normalizeSceneEnvironment({
    ...(grid
      ? {
          grid: {
            ...(grid.color ? { color: grid.color } : {}),
            ...(grid.opacity !== undefined ? { opacity: grid.opacity } : {}),
          },
        }
      : {}),
    ...(ambient
      ? {
          ambient: {
            ...(ambient.color ? { color: ambient.color } : {}),
            ...(ambient.intensity !== undefined ? { intensity: ambient.intensity } : {}),
          },
        }
      : {}),
  });
}

/**
 * Writes the complete domain environment into wire-compatible V1 fields. A null grid color is
 * omitted so older scenes and the "auto contrast" mode share one representation.
 */
export function persistSceneEnvironment(environment: SceneEnvironment): V1SceneEnvironment {
  const normalized = normalizeSceneEnvironment(environment);
  return {
    grid: {
      ...(normalized.grid.color ? { color: { ...normalized.grid.color } } : {}),
      opacity: normalized.grid.opacity,
    },
    ambient: {
      color: { ...normalized.ambient.color },
      intensity: normalized.ambient.intensity,
    },
  };
}
