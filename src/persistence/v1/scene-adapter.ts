import { freezeSceneDocument, markerPaletteColor } from "@/engine/scene-document";
import type { SceneDocument, SceneEffect, SceneMarker } from "@/engine/scene-document";
import { normalizeTableCamera } from "@/engine/table-camera";

import { decodeV1Scene, encodeV1Scene } from "./scene-codec";
import { persistSceneEnvironment, projectSceneEnvironment } from "./scene-environment";
import { persistLivePlayState, projectLivePlayState } from "./scene-live-play";
import { persistObstructionKind, projectObstructionKind } from "./scene-obstruction";
import type { V1Scene, V1WallOfFireEffect } from "./types";

type WallOfFireSceneEffect = Omit<V1WallOfFireEffect, "color"> & {
  readonly kind: "wall-of-fire";
  readonly color: NonNullable<V1WallOfFireEffect["color"]>;
};

type PersistableSceneEffect = SceneEffect | WallOfFireSceneEffect;

export function projectV1Scene(scene: V1Scene): SceneDocument {
  const layers = scene.layers.map((layer) => {
    if (layer.assetLayer) {
      return {
        id: layer.assetLayer.id,
        name: layer.assetLayer.name,
        type: "assets" as const,
        visible: layer.assetLayer.visible,
        assetIds: Object.values(layer.assetLayer.assets)
          .filter((asset) => (asset.type === 0 || asset.type === 1) && asset.transform !== undefined)
          .map((asset) => asset.id),
      };
    }
    if (layer.fogLayer) {
      return {
        id: layer.fogLayer.id,
        name: layer.fogLayer.name,
        type: "fog" as const,
        visible: layer.fogLayer.visible,
        assetIds: [] as const,
        fogPolygons: projectPolygons(layer.fogLayer.fogPolygons),
        fogClearPolygons: projectPolygons(layer.fogLayer.fogClearPolygons),
        obstructionPolygons: projectPolygons(layer.fogLayer.obstructionPolygons),
        lightSources: layer.fogLayer.lightSources.map((light) => ({
          ...(light.id ? { id: light.id } : {}),
          ...(light.name ? { name: light.name } : {}),
          position: { ...(light.position ?? { x: 0, y: 0 }) },
          brightLightDistance: light.brightLightDistance,
          dimLightDistance: light.dimLightDistance,
          color: { ...(light.color ?? { r: 255, g: 255, b: 255, a: 255 }) },
        })),
      };
    }
    if (layer.markerLayer) {
      return {
        id: layer.markerLayer.id,
        name: layer.markerLayer.name,
        type: "markers" as const,
        visible: layer.markerLayer.visible,
        markers: layer.markerLayer.markers.map((marker, index) => ({
          id: marker.id || `marker-${index + 1}`,
          name: marker.name || `Player ${index + 1}`,
          position: marker.position ? { ...marker.position } : { x: 0, y: 0 },
          color: marker.color ? { ...marker.color } : markerPaletteColor(index),
          visionEnabled: marker.visionEnabled !== false,
        })),
      };
    }
    if (layer.effectsLayer) {
      return {
        id: layer.effectsLayer.id,
        name: layer.effectsLayer.name,
        type: "effects" as const,
        visible: layer.effectsLayer.visible,
        effects: layer.effectsLayer.effects.flatMap<SceneEffect>((effect) => {
          if (effect.rain) return [{
            ...effect.rain,
            kind: "rain" as const,
            vertices: effect.rain.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.rain.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.embers) return [{
            ...effect.embers,
            kind: "embers" as const,
            vertices: effect.embers.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.embers.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.fireflies) return [{
            ...effect.fireflies,
            kind: "fireflies" as const,
            vertices: effect.fireflies.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.fireflies.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.cloud) return [{
            ...effect.cloud,
            kind: "cloud" as const,
            vertices: effect.cloud.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.cloud.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.acidPool) return [{
            ...effect.acidPool,
            kind: "acid-pool" as const,
            vertices: effect.acidPool.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.acidPool.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.lavaPool) return [{
            ...effect.lavaPool,
            kind: "lava-pool" as const,
            vertices: effect.lavaPool.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.lavaPool.color ?? { r: 255, g: 255, b: 255 }) },
          }];

          if (effect.iceField) return [{
            ...effect.iceField,
            kind: "ice-field" as const,
            vertices: effect.iceField.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.iceField.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.vortex) return [{
            ...effect.vortex,
            kind: "vortex" as const,
            vertices: effect.vortex.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.vortex.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.creepingVines) return [{
            ...effect.creepingVines,
            kind: "creeping-vines" as const,
            vertices: effect.creepingVines.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.creepingVines.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.underwaterCaustics) return [{
            ...effect.underwaterCaustics,
            kind: "underwater-caustics" as const,
            vertices: effect.underwaterCaustics.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.underwaterCaustics.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.heatShimmer) return [{
            ...effect.heatShimmer,
            kind: "heat-shimmer" as const,
            vertices: effect.heatShimmer.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.heatShimmer.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.rgbShift) return [{
            ...effect.rgbShift,
            kind: "rgb-shift" as const,
            vertices: effect.rgbShift.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.rgbShift.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.arcLightning) return [{
            ...effect.arcLightning,
            kind: "arc-lightning" as const,
            vertices: effect.arcLightning.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.arcLightning.color ?? { r: 160, g: 220, b: 255 }) },
          }];
          if (effect.spiderWebs) return [{
            ...effect.spiderWebs,
            kind: "spider-webs" as const,
            vertices: effect.spiderWebs.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.spiderWebs.color ?? { r: 214, g: 230, b: 246 }) },
          }];
          if (effect.portal) return [{
            ...effect.portal,
            kind: "portal" as const,
            position: { ...effect.portal.position },
            color: { ...(effect.portal.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          if (effect.wallOfFire) return [{
            ...effect.wallOfFire,
            kind: "wall-of-fire" as const,
            vertices: effect.wallOfFire.vertices.map((vertex) => ({ ...vertex })),
            color: { ...(effect.wallOfFire.color ?? { r: 255, g: 255, b: 255 }) },
          }];
          return [];
        }),
      };
    }
    throw new Error("Unsupported persisted layer");
  });
  const assets = scene.layers.flatMap((layer) => {
    const assetLayer = layer.assetLayer;
    if (!assetLayer) return [];
    return Object.values(assetLayer.assets).flatMap((asset, index) => {
      if ((asset.type !== 0 && asset.type !== 1) || !asset.transform) return [];
      const type = asset.type === 1 ? "video" as const : "image" as const;
      return [{
        id: asset.id,
        layerId: assetLayer.id,
        mediaId: asset.id,
        name: `${assetLayer.name || "Assets"} ${type} ${index + 1}`,
        type,
        visible: true,
        intrinsicSize: asset.size ?? { width: asset.transform.width, height: asset.transform.height },
        ...(asset.calibration ? { calibration: { ...asset.calibration } } : {}),
        transform: { ...asset.transform },
        ...(type === "video" && asset.volume !== undefined ? { volume: asset.volume } : {}),
      }];
    });
  });
  return freezeSceneDocument({
    id: scene.id,
    name: scene.name,
    version: scene.version,
    table: normalizeTableCamera({
      originGrid: scene.table?.offset,
      scale: scene.table?.scale,
      displayGrid: scene.table?.displayGrid,
    }),
    environment: projectSceneEnvironment(scene.environment),
    livePlay: projectLivePlayState(scene.livePlay),
    layers,
    assets,
  });
}

export async function hydrateAssetDisplayNames(
  document: SceneDocument,
  getFile: (assetId: string) => Promise<File | null>
): Promise<SceneDocument> {
  const assets = await Promise.all(document.assets.map(async (asset) => {
    const file = await getFile(asset.mediaId);
    if (!file?.name) return asset;
    return { ...asset, name: file.name.replace(/\.[^.]+$/, "") || asset.name };
  }));
  return freezeSceneDocument({ ...document, assets });
}

export function applyAssetVisibilityMetadata(
  document: SceneDocument,
  visibility: Readonly<Record<string, boolean>> | undefined
): SceneDocument {
  if (!visibility) return document;
  return freezeSceneDocument({
    ...document,
    assets: document.assets.map((asset) => ({
      ...asset,
      visible: visibility[asset.id] ?? true,
    })),
  });
}

export function patchV1SceneTransforms(
  source: V1Scene,
  document: SceneDocument,
  version: number
): V1Scene {
  const clone = decodeV1Scene(encodeV1Scene(source));
  const mediaAssets = new Map(document.assets.map((asset) => [asset.id, asset]));
  const sourceLayers = new Map(clone.layers.map((layer) => [
    layer.assetLayer?.id ?? layer.fogLayer?.id ?? layer.effectsLayer?.id ?? layer.markerLayer?.id ?? "",
    layer,
  ]));
  return {
    ...clone,
    name: document.name,
    version,
    table: {
      displayGrid: document.table.displayGrid,
      offset: { ...document.table.originGrid },
      rotation: clone.table?.rotation ?? 0,
      scale: document.table.scale,
    },
    environment: persistSceneEnvironment(document.environment),
    livePlay: persistLivePlayState(document.livePlay),
    layers: document.layers.map((domainLayer) => {
      const layer = sourceLayers.get(domainLayer.id);
      if (layer?.assetLayer) {
        if (domainLayer.type !== "assets") throw new Error(`Layer '${domainLayer.id}' changed type`);
        return {
          assetLayer: {
            ...layer.assetLayer,
            name: domainLayer.name,
            visible: domainLayer.visible,
            assets: synchronizeAssets(layer.assetLayer.id, layer.assetLayer.assets, mediaAssets),
          },
        };
      }
      if (layer?.fogLayer) {
        if (domainLayer.type !== "fog") throw new Error(`Layer '${domainLayer.id}' changed type`);
        return {
          fogLayer: {
            ...layer.fogLayer,
            name: domainLayer.name,
            visible: domainLayer.visible,
            fogPolygons: persistPolygons(domainLayer.fogPolygons, 0),
            fogClearPolygons: persistPolygons(domainLayer.fogClearPolygons, 1),
            obstructionPolygons: persistPolygons(domainLayer.obstructionPolygons, 2),
            lightSources: domainLayer.lightSources.map((light) => ({
              ...(light.id ? { id: light.id } : {}),
              ...(light.name ? { name: light.name } : {}),
              position: { ...light.position },
              brightLightDistance: light.brightLightDistance,
              dimLightDistance: light.dimLightDistance,
              color: { ...light.color },
            })),
          },
        };
      }
      if (layer?.effectsLayer) {
        if (domainLayer.type !== "effects") throw new Error(`Layer '${domainLayer.id}' changed type`);
        return {
          effectsLayer: {
            ...layer.effectsLayer,
            name: domainLayer.name,
            visible: domainLayer.visible,
            effects: persistEffects(domainLayer.effects),
          },
        };
      }
      if (layer?.markerLayer) {
        if (domainLayer.type !== "markers") throw new Error(`Layer '${domainLayer.id}' changed type`);
        return {
          markerLayer: {
            ...layer.markerLayer,
            name: domainLayer.name,
            visible: domainLayer.visible,
            markers: persistMarkers(domainLayer.markers),
          },
        };
      }
      if (domainLayer.type === "assets") {
        return {
          assetLayer: {
            id: domainLayer.id,
            name: domainLayer.name,
            visible: domainLayer.visible,
            type: 0,
            assets: synchronizeAssets(domainLayer.id, {}, mediaAssets),
          },
        };
      }
      if (domainLayer.type === "fog") {
        return {
          fogLayer: {
            id: domainLayer.id,
            name: domainLayer.name,
            visible: domainLayer.visible,
            type: 1,
            lightSources: domainLayer.lightSources.map((light) => ({
              ...(light.id ? { id: light.id } : {}),
              ...(light.name ? { name: light.name } : {}),
              position: { ...light.position },
              brightLightDistance: light.brightLightDistance,
              dimLightDistance: light.dimLightDistance,
              color: { ...light.color },
            })),
            obstructionPolygons: persistPolygons(domainLayer.obstructionPolygons, 2),
            fogPolygons: persistPolygons(domainLayer.fogPolygons, 0),
            fogClearPolygons: persistPolygons(domainLayer.fogClearPolygons, 1),
          },
        };
      }
      if (domainLayer.type === "markers") {
        return {
          markerLayer: {
            id: domainLayer.id,
            name: domainLayer.name,
            visible: domainLayer.visible,
            type: 4,
            markers: persistMarkers(domainLayer.markers),
          },
        };
      }
      return {
        effectsLayer: {
          id: domainLayer.id,
          name: domainLayer.name,
          visible: domainLayer.visible,
          type: 3,
          effects: persistEffects(domainLayer.effects),
        },
      };
    }),
  };
}

function persistMarkers(markers: readonly SceneMarker[]) {
  return markers.map((marker) => ({
    id: marker.id,
    name: marker.name,
    position: { ...marker.position },
    color: { ...marker.color },
    visionEnabled: marker.visionEnabled,
  }));
}

function persistEffects(effects: readonly PersistableSceneEffect[]) {
  return effects.map((effect) => {
    const common = {
      id: effect.id,
      name: effect.name,
      visible: effect.visible,
      seed: effect.seed,
      color: { ...effect.color },
      opacity: effect.opacity,
    };
    if (effect.kind === "portal") {
      return { portal: {
        ...common,
        position: { ...effect.position },
        radius: effect.radius,
        swirl: effect.swirl,
        rim: effect.rim,
        speed: effect.speed,
        turbulence: effect.turbulence,
      } };
    }
    const vertices = effect.vertices.map((vertex) => ({ ...vertex }));
    switch (effect.kind) {
      case "rain":
        return { rain: { ...common, vertices, density: effect.density, speed: effect.speed, dropSize: effect.dropSize } };
      case "embers":
        return { embers: { ...common, vertices, density: effect.density, speed: effect.speed, particleSize: effect.particleSize } };
      case "fireflies":
        return { fireflies: { ...common, vertices, density: effect.density, speed: effect.speed, particleSize: effect.particleSize } };
      case "cloud":
        return { cloud: {
          ...common,
          vertices,
          coverage: effect.coverage,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "acid-pool":
        return { acidPool: {
          ...common,
          vertices,
          bubbles: effect.bubbles,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "lava-pool":
        return { lavaPool: {
          ...common,
          vertices,
          crust: effect.crust,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
          minTemperature: effect.minTemperature,
          maxTemperature: effect.maxTemperature,
        } };
      case "ice-field":
        return { iceField: {
          ...common,
          vertices,
          frost: effect.frost,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "creeping-vines":
        return { creepingVines: {
          ...common,
          vertices,
          growth: effect.growth,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "underwater-caustics":
        return { underwaterCaustics: {
          ...common,
          vertices,
          intensity: effect.intensity,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "heat-shimmer":
        return { heatShimmer: {
          ...common,
          vertices,
          intensity: effect.intensity,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "rgb-shift":
        return { rgbShift: {
          ...common,
          vertices,
          intensity: effect.intensity,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "arc-lightning":
        return { arcLightning: {
          ...common,
          vertices,
          width: effect.width,
          intensity: effect.intensity,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "spider-webs":
        return { spiderWebs: {
          ...common,
          vertices,
          coverage: effect.coverage,
          speed: effect.speed,
          scale: effect.scale,
          turbulence: effect.turbulence,
        } };
      case "vortex":
        return { vortex: {
          ...common,
          vertices,
          swirl: effect.swirl,
          speed: effect.speed,
          eyeSize: effect.eyeSize,
          clockwise: effect.clockwise,
          turbulence: effect.turbulence,
        } };
      case "wall-of-fire":
        return { wallOfFire: {
          ...common,
          vertices,
          width: effect.width,
          intensity: effect.intensity,
          speed: effect.speed,
          turbulence: effect.turbulence,
        } };
      default:
        return assertNever(effect);
    }
  });
}

function assertNever(value: never): never {
  throw new Error(`Unsupported effect '${(value as { kind?: string }).kind ?? "unknown"}'`);
}

function projectPolygons(polygons: readonly import("./types").V1Polygon[]) {
  return polygons.map((polygon) => {
    const kind = projectObstructionKind(polygon.obstructionKind);
    return {
      ...(polygon.id ? { id: polygon.id } : {}),
      ...(polygon.name ? { name: polygon.name } : {}),
      vertices: polygon.verticies.map((vertex) => ({ ...vertex })),
      visibleOnTable: polygon.visibleOnTable,
      ...(kind !== "wall" ? { kind } : {}),
      ...(polygon.open === true ? { open: true } : {}),
    };
  });
}

function persistPolygons(
  polygons: readonly import("@/engine/scene-document").FogPolygon[],
  type: 0 | 1 | 2
) {
  return polygons.map((polygon) => {
    const kind = polygon.kind ?? "wall";
    const obstructionKind = type === 2 ? persistObstructionKind(kind) : undefined;
    const open = type === 2 && (kind === "door" || kind === "portcullis") && polygon.open === true;
    return {
      ...(polygon.id ? { id: polygon.id } : {}),
      ...(polygon.name ? { name: polygon.name } : {}),
      type,
      verticies: polygon.vertices.map((vertex) => ({ ...vertex })),
      visibleOnTable: polygon.visibleOnTable,
      ...(obstructionKind !== undefined ? { obstructionKind } : {}),
      ...(open ? { open: true } : {}),
    };
  });
}

function synchronizeAssets(
  layerId: string,
  sourceAssets: Readonly<Record<string, import("./types").V1Asset>>,
  mediaAssets: ReadonlyMap<string, SceneDocument["assets"][number]>
) {
  const sourceEntries = Object.entries(sourceAssets);
  const sourceById = new Map(sourceEntries.map(([key, asset]) => [asset.id, { key, asset }]));
  const entries = new Map<string, import("./types").V1Asset>();
  for (const media of mediaAssets.values()) {
    if (media.layerId !== layerId) continue;
    const sourceEntry = sourceById.get(media.id);
    const key = sourceEntry?.key ?? media.id;
    const source = sourceEntry?.asset;
    const base = source ? withoutV1Fields(source, source.type === 1 ? ["volume", "calibration"] : ["calibration"]) : undefined;
    entries.set(key, {
      ...(base ?? {}),
      id: media.id,
      type: media.type === "video" ? 1 : 0,
      size: { ...media.intrinsicSize },
      transform: { ...media.transform },
      ...(media.calibration ? { calibration: { ...media.calibration } } : {}),
      ...(media.type === "video" && media.volume !== undefined ? { volume: media.volume } : {}),
    });
  }
  for (const [key, asset] of sourceEntries) {
    if (entries.has(key)) continue;
    if (mediaAssets.has(asset.id)) continue;
    if (asset.type === 0 || asset.type === 1) continue;
    entries.set(key, asset);
  }
  return Object.fromEntries(entries);
}

function withoutV1Fields(
  asset: import("./types").V1Asset,
  fields: readonly (keyof import("./types").V1Asset)[]
): import("./types").V1Asset {
  const copy: Record<string, unknown> = { ...asset };
  for (const field of fields) delete copy[field];
  return copy as unknown as import("./types").V1Asset;
}
