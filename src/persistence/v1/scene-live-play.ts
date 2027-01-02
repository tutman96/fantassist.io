import { normalizeLivePlayState } from "@/engine/scene-document";
import type { LivePlayState } from "@/engine/scene-document";
import type { V1LivePlayState } from "./types";

export function projectLivePlayState(value: V1LivePlayState | undefined): LivePlayState {
  const explored = value?.explored;
  return normalizeLivePlayState({
    ...(value
      ? {
          active: value.active,
          ...(value.visionRadius !== undefined ? { visionRadius: value.visionRadius } : {}),
        }
      : {}),
    ...(explored && explored.cells.length === explored.columns * explored.rows
      ? {
          explored: {
            originX: explored.originX,
            originY: explored.originY,
            columns: explored.columns,
            rows: explored.rows,
            ...(explored.cellsPerGrid !== undefined ? { cellsPerGrid: explored.cellsPerGrid } : {}),
            cells: explored.cells,
          },
        }
      : {}),
  });
}

export function persistLivePlayState(state: LivePlayState): V1LivePlayState {
  const normalized = normalizeLivePlayState(state);
  return {
    active: normalized.active,
    visionRadius: normalized.visionRadius,
    ...(normalized.explored
      ? {
          explored: {
            originX: normalized.explored.originX,
            originY: normalized.explored.originY,
            columns: normalized.explored.columns,
            rows: normalized.explored.rows,
            cellsPerGrid: normalized.explored.cellsPerGrid,
            cells: Uint8Array.from(normalized.explored.cells),
          },
        }
      : {}),
  };
}
