import {
  EXPLORED_CELLS_PER_GRID,
  freezeLivePlayState,
  freezeSceneDocument,
  obstructionBlocksLight,
  upsampleExploredMask,
} from "./scene-document";
import type { ExploredMask, SceneDocument } from "./scene-document";

interface VisionOrigin {
  readonly x: number;
  readonly y: number;
}

export function collectVisionOrigins(scene: SceneDocument): readonly VisionOrigin[] {
  const origins: VisionOrigin[] = [];
  for (const layer of scene.layers) {
    if (layer.type !== "markers" || !layer.visible) continue;
    for (const marker of layer.markers) {
      if (!marker.visionEnabled) continue;
      origins.push({ x: marker.position.x, y: marker.position.y });
    }
  }
  return origins;
}

export function revealExplored(scene: SceneDocument): SceneDocument {
  const livePlay = scene.livePlay;
  if (!livePlay.active) return scene;
  const origins = collectVisionOrigins(scene);
  if (origins.length === 0) return scene;
  const cellsPerGrid = EXPLORED_CELLS_PER_GRID;
  const radius = livePlay.visionRadius;
  const segments = collectVisionSegments(scene);
  const previous = livePlay.explored;
  const existing = previous && previous.cellsPerGrid !== cellsPerGrid
    ? upsampleExploredMask(previous, cellsPerGrid)
    : previous;
  const maskUpgraded = existing !== previous;

  const minOriginX = Math.min(...origins.map((origin) => origin.x));
  const maxOriginX = Math.max(...origins.map((origin) => origin.x));
  const minOriginY = Math.min(...origins.map((origin) => origin.y));
  const maxOriginY = Math.max(...origins.map((origin) => origin.y));
  const needMinCellX = Math.floor((minOriginX - radius) * cellsPerGrid);
  const needMaxCellX = Math.ceil((maxOriginX + radius) * cellsPerGrid) - 1;
  const needMinCellY = Math.floor((minOriginY - radius) * cellsPerGrid);
  const needMaxCellY = Math.ceil((maxOriginY + radius) * cellsPerGrid) - 1;

  const existingMinX = existing ? existing.originX * cellsPerGrid : needMinCellX;
  const existingMaxX = existing ? existingMinX + existing.columns - 1 : needMaxCellX;
  const existingMinY = existing ? existing.originY * cellsPerGrid : needMinCellY;
  const existingMaxY = existing ? existingMinY + existing.rows - 1 : needMaxCellY;

  const minCellX = Math.min(needMinCellX, existingMinX);
  const maxCellX = Math.max(needMaxCellX, existingMaxX);
  const minCellY = Math.min(needMinCellY, existingMinY);
  const maxCellY = Math.max(needMaxCellY, existingMaxY);
  const newOriginX = Math.floor(minCellX / cellsPerGrid);
  const newOriginY = Math.floor(minCellY / cellsPerGrid);
  const newMinCellX = newOriginX * cellsPerGrid;
  const newMinCellY = newOriginY * cellsPerGrid;
  const columns = maxCellX - newMinCellX + 1;
  const rows = maxCellY - newMinCellY + 1;

  const sameBounds = existing !== undefined &&
    existing.originX === newOriginX &&
    existing.originY === newOriginY &&
    existing.columns === columns &&
    existing.rows === rows;
  let cells: Uint8Array;
  if (sameBounds && existing) {
    cells = Uint8Array.from(existing.cells);
  } else {
    cells = new Uint8Array(columns * rows);
    if (existing) {
      const offsetX = existing.originX * cellsPerGrid - newMinCellX;
      const offsetY = existing.originY * cellsPerGrid - newMinCellY;
      for (let row = 0; row < existing.rows; row += 1) {
        const sourceStart = row * existing.columns;
        const targetStart = (row + offsetY) * columns + offsetX;
        cells.set(existing.cells.subarray(sourceStart, sourceStart + existing.columns), targetStart);
      }
    }
  }

  let revealedNew = false;
  const startCellX = Math.max(newMinCellX, needMinCellX);
  const endCellX = Math.min(newMinCellX + columns - 1, needMaxCellX);
  const startCellY = Math.max(newMinCellY, needMinCellY);
  const endCellY = Math.min(newMinCellY + rows - 1, needMaxCellY);
  for (let cellY = startCellY; cellY <= endCellY; cellY += 1) {
    const pointY = (cellY + 0.5) / cellsPerGrid;
    for (let cellX = startCellX; cellX <= endCellX; cellX += 1) {
      const localX = cellX - newMinCellX;
      const localY = cellY - newMinCellY;
      const index = localY * columns + localX;
      if (cells[index] === 255) continue;
      const pointX = (cellX + 0.5) / cellsPerGrid;
      if (!isVisibleFromAnyOrigin(origins, pointX, pointY, radius, segments)) continue;
      cells[index] = 255;
      revealedNew = true;
    }
  }
  let maskChanged = revealedNew || maskUpgraded;

  const previousCellValue = (cellX: number, cellY: number): number => {
    if (!existing) return 0;
    const localX = cellX - existing.originX * cellsPerGrid;
    const localY = cellY - existing.originY * cellsPerGrid;
    if (localX < 0 || localY < 0 || localX >= existing.columns || localY >= existing.rows) return 0;
    return existing.cells[localY * existing.columns + localX];
  };
  const edgeMinCellX = Math.max(newMinCellX, needMinCellX - 1);
  const edgeMaxCellX = Math.min(newMinCellX + columns - 1, needMaxCellX + 1);
  const edgeMinCellY = Math.max(newMinCellY, needMinCellY - 1);
  const edgeMaxCellY = Math.min(newMinCellY + rows - 1, needMaxCellY + 1);
  const cellValue = (cellX: number, cellY: number): number => {
    const localX = cellX - newMinCellX;
    const localY = cellY - newMinCellY;
    if (localX < 0 || localY < 0 || localX >= columns || localY >= rows) return 0;
    return cells[localY * columns + localX];
  };
  const sampleStep = 4;
  const coverageSamples = sampleStep * sampleStep + 1;
  for (let cellY = edgeMinCellY; cellY <= edgeMaxCellY; cellY += 1) {
    for (let cellX = edgeMinCellX; cellX <= edgeMaxCellX; cellX += 1) {
      const localX = cellX - newMinCellX;
      const localY = cellY - newMinCellY;
      const index = localY * columns + localX;
      const current = cells[index];
      const previousValue = previousCellValue(cellX, cellY);
      const neighbors = [
        cellValue(cellX - 1, cellY),
        cellValue(cellX + 1, cellY),
        cellValue(cellX, cellY - 1),
        cellValue(cellX, cellY + 1),
      ];
      const needsCoverage = (current > 0 && current < 255)
        || (current === 255 && previousValue !== 255 && neighbors.some((value) => value === 0))
        || (current === 0 && neighbors.some((value) => value > 0));
      if (!needsCoverage) continue;
      let covered = isVisibleFromAnyOrigin(
        origins,
        (cellX + 0.5) / cellsPerGrid,
        (cellY + 0.5) / cellsPerGrid,
        radius,
        segments
      ) ? 1 : 0;
      for (let sampleY = 0; sampleY < sampleStep; sampleY += 1) {
        const pointY = (cellY + (sampleY + 0.5) / sampleStep) / cellsPerGrid;
        for (let sampleX = 0; sampleX < sampleStep; sampleX += 1) {
          const pointX = (cellX + (sampleX + 0.5) / sampleStep) / cellsPerGrid;
          if (isVisibleFromAnyOrigin(origins, pointX, pointY, radius, segments)) covered += 1;
        }
      }
      const coverage = Math.round(covered / coverageSamples * 255);
      const nextValue = Math.max(previousValue, coverage);
      if (nextValue !== current) {
        cells[index] = nextValue;
        maskChanged = true;
      }
    }
  }
  if (!maskChanged) return scene;

  const explored: ExploredMask = { originX: newOriginX, originY: newOriginY, columns, rows, cellsPerGrid, cells };
  return freezeSceneDocument({
    ...scene,
    livePlay: freezeLivePlayState({
      ...livePlay,
      explored,
    }),
  });
}

function isVisibleFromAnyOrigin(
  origins: readonly VisionOrigin[],
  pointX: number,
  pointY: number,
  radius: number,
  segments: readonly number[]
): boolean {
  for (const origin of origins) {
    const distance = Math.hypot(pointX - origin.x, pointY - origin.y);
    if (distance > radius) continue;
    if (distance <= 1e-6 || !segmentBlocksAny(origin.x, origin.y, pointX, pointY, segments)) return true;
  }
  return false;
}

function collectVisionSegments(scene: SceneDocument): number[] {
  const segments: number[] = [];
  for (const layer of scene.layers) {
    if (layer.type !== "fog" || !layer.visible) continue;
    for (const polygon of layer.obstructionPolygons) {
      if (!polygon.visibleOnTable) continue;
      if (!obstructionBlocksLight(polygon.kind ?? "wall", polygon.open === true)) continue;
      for (let index = 0; index < polygon.vertices.length - 1; index += 1) {
        const start = polygon.vertices[index];
        const end = polygon.vertices[index + 1];
        if (start.x === end.x && start.y === end.y) continue;
        segments.push(start.x, start.y, end.x, end.y);
      }
    }
  }
  return segments;
}

function segmentBlocksAny(originX: number, originY: number, pointX: number, pointY: number, segments: readonly number[]): boolean {
  const rayX = pointX - originX;
  const rayY = pointY - originY;
  for (let index = 0; index + 3 < segments.length; index += 4) {
    const ax = segments[index];
    const ay = segments[index + 1];
    const bx = segments[index + 2];
    const by = segments[index + 3];
    if (segmentBlocksRay(originX, originY, rayX, rayY, ax, ay, bx, by)) return true;
  }
  return false;
}

function segmentBlocksRay(
  originX: number,
  originY: number,
  rayX: number,
  rayY: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): boolean {
  const wallX = bx - ax;
  const wallY = by - ay;
  const denominator = rayX * wallY - rayY * wallX;
  if (Math.abs(denominator) > 1e-6) {
    const deltaX = ax - originX;
    const deltaY = ay - originY;
    const rayT = (deltaX * wallY - deltaY * wallX) / denominator;
    const wallT = (deltaX * rayY - deltaY * rayX) / denominator;
    return rayT > 1e-6 && rayT < 1 - 1e-6 && wallT >= -1e-6 && wallT <= 1 + 1e-6;
  }
  if (Math.abs((ax - originX) * rayY - (ay - originY) * rayX) > 1e-6) return false;
  const rayLengthSquared = rayX * rayX + rayY * rayY;
  if (rayLengthSquared <= 1e-12) return false;
  const start = ((ax - originX) * rayX + (ay - originY) * rayY) / rayLengthSquared;
  const end = ((bx - originX) * rayX + (by - originY) * rayY) / rayLengthSquared;
  return Math.max(Math.min(start, end), 1e-6) < Math.min(Math.max(start, end), 1 - 1e-6);
}
