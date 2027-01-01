import { getTableBounds } from "@/engine/table-camera";
import type { DisplayConfiguration, TableCamera } from "@/engine/table-camera";

/**
 * Shared camera-relative top-down perspective for effects that move off the table plane.
 *
 * Grid coordinates remain authoritative (ADR 0002). Depth is a transient render-space fraction of
 * radial scale about the physical table center, where 0 lies on the table plane and positive values
 * are toward the overhead camera. The center depends only on the physical table camera and display,
 * never on editor pan or zoom.
 */
export interface EffectPerspective {
  readonly centerGrid: readonly [number, number];
}

export function compileEffectPerspective(table: TableCamera, display: DisplayConfiguration): EffectPerspective {
  const bounds = getTableBounds(table, display);
  return Object.freeze({
    centerGrid: Object.freeze([
      (bounds.left + bounds.right) / 2,
      (bounds.top + bounds.bottom) / 2,
    ] as const),
  });
}

export function effectPerspectiveCenter(table: TableCamera, display: DisplayConfiguration): readonly [number, number] {
  return compileEffectPerspective(table, display).centerGrid;
}
