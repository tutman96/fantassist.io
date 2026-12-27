import type { V1FogLayer, V1LightSource, V1Polygon, V1Scene } from "./types";

/**
 * Older browser bundles that predate named geometry fields decode/re-encode scenes without
 * polygon/light ids and names. When a save arrives with no geometry metadata anywhere but the
 * stored cloud scene has metadata, splice the previous metadata back by layer/collection/index
 * so an open stale tab cannot silently erase names and stable ids.
 */
export function preserveStrippedGeometryMetadata(previous: V1Scene, next: V1Scene): V1Scene {
  if (countGeometryMetadata(next) > 0 || countGeometryMetadata(previous) === 0) return next;
  const previousFogLayers = new Map<string, V1FogLayer>();
  for (const layer of previous.layers) {
    if (layer.fogLayer) previousFogLayers.set(layer.fogLayer.id, layer.fogLayer);
  }
  let changed = false;
  const layers = next.layers.map((layer) => {
    const fog = layer.fogLayer;
    if (!fog) return layer;
    const previousFog = previousFogLayers.get(fog.id);
    if (!previousFog) return layer;
    const fogPolygons = mergePolygons(previousFog.fogPolygons, fog.fogPolygons);
    const fogClearPolygons = mergePolygons(previousFog.fogClearPolygons, fog.fogClearPolygons);
    const obstructionPolygons = mergePolygons(previousFog.obstructionPolygons, fog.obstructionPolygons);
    const lightSources = mergeLights(previousFog.lightSources, fog.lightSources);
    if (fogPolygons === fog.fogPolygons && fogClearPolygons === fog.fogClearPolygons
      && obstructionPolygons === fog.obstructionPolygons && lightSources === fog.lightSources) {
      return layer;
    }
    changed = true;
    return {
      fogLayer: {
        ...fog,
        fogPolygons,
        fogClearPolygons,
        obstructionPolygons,
        lightSources,
      },
    };
  });
  return changed ? { ...next, layers } : next;
}

function countGeometryMetadata(scene: V1Scene): number {
  let count = 0;
  for (const layer of scene.layers) {
    const fog = layer.fogLayer;
    if (!fog) continue;
    for (const polygon of [...fog.fogPolygons, ...fog.fogClearPolygons, ...fog.obstructionPolygons]) {
      if (polygon.id) count += 1;
      if (polygon.name) count += 1;
    }
    for (const light of fog.lightSources) {
      if (light.id) count += 1;
      if (light.name) count += 1;
    }
  }
  return count;
}

function mergePolygons(previous: readonly V1Polygon[], next: readonly V1Polygon[]): readonly V1Polygon[] {
  if (previous.length !== next.length) return next;
  let changed = false;
  const merged = next.map((polygon, index) => {
    const source = previous[index];
    if (!source) return polygon;
    const id = polygon.id ?? source.id;
    const name = polygon.name ?? source.name;
    if (id === polygon.id && name === polygon.name) return polygon;
    changed = true;
    return {
      ...polygon,
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
    };
  });
  return changed ? merged : next;
}

function mergeLights(previous: readonly V1LightSource[], next: readonly V1LightSource[]): readonly V1LightSource[] {
  if (previous.length !== next.length) return next;
  let changed = false;
  const merged = next.map((light, index) => {
    const source = previous[index];
    if (!source) return light;
    const id = light.id ?? source.id;
    const name = light.name ?? source.name;
    if (id === light.id && name === light.name) return light;
    changed = true;
    return {
      ...light,
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
    };
  });
  return changed ? merged : next;
}
