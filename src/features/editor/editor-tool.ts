import type { SceneEngine } from "@/engine/scene-engine";
import { markerPaletteColor } from "@/engine/scene-document";
import type { SceneEffect, SceneMarker } from "@/engine/scene-document";

export type EditorTool = "assets" | "fog" | "fog-clear" | "wall" | "light" | "effects" | "live" | "table";
export type EffectTool = SceneEffect["kind"];

export function ensureAssetLayer(engine: SceneEngine, createId: () => string = () => crypto.randomUUID()): string {
  const existing = [...engine.getSnapshot().scene.layers].reverse().find((layer) => layer.type === "assets");
  if (existing) return existing.id;
  const id = createId();
  const result = engine.dispatch({
    type: "layer.insert",
    layer: { id, name: "Assets", type: "assets", visible: true, assetIds: [] },
  });
  if (!result.ok) throw new Error(result.error);
  return id;
}

export function ensureFogLayer(engine: SceneEngine, createId: () => string = () => crypto.randomUUID()): string {
  const existing = [...engine.getSnapshot().scene.layers].reverse().find((layer) => layer.type === "fog");
  if (existing) {
    engine.dispatch({ type: "fog.layer.select", layerId: existing.id });
    return existing.id;
  }
  const id = createId();
  const result = engine.dispatch({
    type: "layer.insert",
    layer: {
      id,
      name: "Fog",
      type: "fog",
      visible: true,
      assetIds: [],
      fogPolygons: [],
      fogClearPolygons: [],
      obstructionPolygons: [],
      lightSources: [],
    },
  });
  if (!result.ok) throw new Error(result.error);
  engine.dispatch({ type: "fog.layer.select", layerId: id });
  return id;
}

export function ensureEffectsLayer(engine: SceneEngine, createId: () => string = () => crypto.randomUUID()): string {
  const existing = [...engine.getSnapshot().scene.layers].reverse().find((layer) => layer.type === "effects");
  if (existing) return existing.id;
  const id = createId();
  const result = engine.dispatch({
    type: "layer.insert",
    layer: { id, name: "Effects", type: "effects", visible: true, effects: [] },
  });
  if (!result.ok) throw new Error(result.error);
  return id;
}

export function createMarkerLayer(engine: SceneEngine, createId: () => string = () => crypto.randomUUID()): string {
  const id = createId();
  const result = engine.dispatch({
    type: "layer.insert",
    layer: { id, name: "Players", type: "markers", visible: true, markers: [] },
  });
  if (!result.ok) throw new Error(result.error);
  engine.dispatch({ type: "layer.select", layerId: id });
  return id;
}

export function ensureMarkerLayer(engine: SceneEngine, createId: () => string = () => crypto.randomUUID()): string {
  const existing = [...engine.getSnapshot().scene.layers].reverse().find((layer) => layer.type === "markers");
  if (existing) return existing.id;
  return createMarkerLayer(engine, createId);
}

export function addPlayerMarker(
  engine: SceneEngine,
  options: {
    readonly layerId?: string;
    readonly position?: { readonly x: number; readonly y: number };
    readonly id?: () => string;
  } = {}
): { readonly layerId: string; readonly marker: SceneMarker } {
  const layerId = options.layerId ?? ensureMarkerLayer(engine);
  const scene = engine.getSnapshot().scene;
  const layers = scene.layers.filter((layer) => layer.type === "markers");
  const totalMarkers = layers.reduce((count, layer) => count + (layer.type === "markers" ? layer.markers.length : 0), 0);
  const layer = layers.find((candidate) => candidate.id === layerId);
  if (!layer || layer.type !== "markers") throw new Error(`Unknown marker layer '${layerId}'`);
  const marker: SceneMarker = {
    id: (options.id ?? (() => crypto.randomUUID()))(),
    name: `Player ${totalMarkers + 1}`,
    position: options.position ? { ...options.position } : { x: 0, y: 0 },
    color: markerPaletteColor(totalMarkers),
    visionEnabled: true,
  };
  const result = engine.dispatch({ type: "marker.insert", layerId, marker });
  if (!result.ok) throw new Error(result.error);
  return { layerId, marker };
}
