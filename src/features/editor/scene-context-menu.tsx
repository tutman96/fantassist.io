"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ClipboardPaste, Copy, CopyPlus, DoorClosed, DoorOpen, Eye, EyeOff, ImageUp, Trash2 } from "lucide-react";

import type { SceneCommand, SceneContextTarget, SceneEngine, SceneEngineSnapshot } from "@/engine/scene-engine";
import type { FogPolygon, ObstructionKind, SceneDocument, SceneEffect, SceneLight } from "@/engine/scene-document";
import { isOpenableObstruction } from "@/engine/scene-document";
import type { GridPoint } from "@/engine/table-camera";
import { editorEffectDefinition } from "@/features/editor/effect-definitions";
import { useEditorScene } from "@/features/scenes/editor-scene-context";
import { cn } from "@/lib/utils";

export type SceneContextMenuTarget = SceneContextTarget | { readonly kind: "canvas" };

export interface SceneContextMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly target: SceneContextMenuTarget;
}

const MENU_WIDTH = 224;
const OBSTRUCTION_KIND_LABELS: Record<ObstructionKind, string> = {
  wall: "Wall",
  door: "Door",
  window: "Window",
  portcullis: "Portcullis",
};

export function SceneContextMenu({
  menu,
  engine,
  sceneSnapshot,
  onClose,
}: {
  readonly menu: SceneContextMenuRequest;
  readonly engine: SceneEngine;
  readonly sceneSnapshot: SceneEngineSnapshot;
  readonly onClose: () => void;
}) {
  const editorScene = useEditorScene();
  const menuRef = useRef<HTMLDivElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scene = sceneSnapshot.scene;
  const target = menu.target;
  const asset = target.kind === "asset"
    ? scene.assets.find((candidate) => candidate.id === target.assetId)
    : undefined;
  const assetLayer = asset
    ? scene.layers.find((layer) => layer.id === asset.layerId && layer.type === "assets")
    : undefined;
  const orderIndex = asset && assetLayer?.type === "assets" ? assetLayer.assetIds.indexOf(asset.id) : -1;
  const orderCount = assetLayer?.type === "assets" ? assetLayer.assetIds.length : 0;
  const effectRecord = target.kind === "effect" ? findEffectRecord(scene, target.selection) : undefined;
  const lightRecord = target.kind === "light" ? findLightRecord(scene, target.selection) : undefined;
  const fogRecord = target.kind === "fog" ? findFogRecord(scene, target.selection) : undefined;
  const effect = effectRecord?.effect;
  const effectCount = effectRecord?.layer.effects.length ?? 0;
  const effectOrderIndex = effectRecord?.index ?? -1;
  const effectDefinition = effect ? editorEffectDefinition(effect) : undefined;
  const fogKind = fogRecord ? fogRecord.polygon.kind ?? "wall" : "wall";
  const fogKindLabel = OBSTRUCTION_KIND_LABELS[fogKind];
  const estimatedHeight = target.kind === "asset"
    ? 330
    : target.kind === "effect"
      ? 245
      : target.kind === "light"
        ? 125
        : target.kind === "fog"
          ? (isOpenableObstruction(fogKind) ? 245 : 215)
          : 64;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - estimatedHeight - 8));
  const targetExists = target.kind === "canvas"
    || (target.kind === "asset" && asset) || (target.kind === "effect" && effectRecord)
    || (target.kind === "light" && lightRecord) || (target.kind === "fog" && fogRecord);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const perform = (command: SceneCommand) => {
    setError(null);
    const result = engine.dispatch(command);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onClose();
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setBusy(false);
      onClose();
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : "Unable to complete this action");
    }
  };

  const moveFocus = (delta: number) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = (currentIndex + delta + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  if (!targetExists) return null;

  const header = target.kind === "asset" && asset
    ? { eyebrow: "Asset", title: asset.name }
    : target.kind === "effect" && effect
      ? { eyebrow: "Effect", title: effect.name }
      : target.kind === "light" && lightRecord
        ? { eyebrow: "Light", title: lightRecord.light.name?.trim() || `Light ${lightRecord.index + 1}` }
        : target.kind === "fog" && fogRecord
          ? {
              eyebrow: target.selection.collection === "wall" ? fogKindLabel : target.selection.collection === "fog" ? "Fog" : "Clear",
              title: fogRecord.polygon.name?.trim() || fogPolygonFallbackLabel(target.selection.collection, fogRecord.polygon, target.selection.polygonIndex),
            }
          : null;

  const duplicateEffect = () => {
    if (!effect || !effectRecord) return;
    const copy: SceneEffect = effect.kind === "portal"
      ? { ...effect, id: crypto.randomUUID(), name: copyName(effect.name), color: { ...effect.color }, position: offsetPoint(effect.position) }
      : { ...effect, id: crypto.randomUUID(), name: copyName(effect.name), color: { ...effect.color }, vertices: effect.vertices.map(offsetPoint) };
    perform({ type: "effect.insert", layerId: effectRecord.layer.id, effect: copy, index: effectRecord.index + 1 });
  };

  const duplicateLight = () => {
    if (!lightRecord) return;
    const { layer, light, index } = lightRecord;
    const copy: SceneLight = {
      ...light,
      id: crypto.randomUUID(),
      name: copyName(light.name?.trim() || `Light ${index + 1}`),
      position: offsetPoint(light.position),
      color: { ...light.color },
    };
    perform({ type: "light.insert", layerId: layer.id, light: copy, index: index + 1 });
  };

  const duplicateFog = () => {
    if (!fogRecord || target.kind !== "fog") return;
    const copy: FogPolygon = {
      ...fogRecord.polygon,
      id: crypto.randomUUID(),
      ...(fogRecord.polygon.name?.trim() ? { name: copyName(fogRecord.polygon.name) } : {}),
      vertices: fogRecord.polygon.vertices.map(offsetPoint),
    };
    perform({
      type: "fog.polygon.insert",
      layerId: fogRecord.layer.id,
      collection: target.selection.collection,
      polygon: copy,
      index: target.selection.polygonIndex + 1,
    });
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={header ? `${header.title} actions` : "Canvas actions"}
      className="fixed z-[70] min-w-56 border border-violet-200/20 bg-[#0c0b1d]/98 p-1 text-sm text-white shadow-[0_22px_70px_rgba(0,0,0,0.68)] backdrop-blur-xl"
      style={{ left, top, width: MENU_WIDTH }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveFocus(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          moveFocus(-1);
        } else if (event.key === "Home") {
          event.preventDefault();
          const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
          first?.focus();
        } else if (event.key === "End") {
          event.preventDefault();
          const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
          items?.[items.length - 1]?.focus();
        }
      }}
    >
      {header ? (
        <div className="mb-1 border-b border-violet-300/10 px-2.5 py-2">
          <p className="font-mono text-[9px] tracking-[0.08em] text-violet-100/40 uppercase">{header.eyebrow}</p>
          <p className="mt-0.5 truncate text-[11px] text-violet-50" title={header.title}>{header.title}</p>
        </div>
      ) : null}
      {target.kind === "asset" && asset ? (
        <>
          <ContextMenuItem
            icon={<CopyPlus />}
            label="Duplicate"
            shortcut="⌘D"
            disabled={!editorScene || busy}
            onSelect={() => {
              if (editorScene) void run(() => editorScene.duplicateAsset(asset.id));
            }}
          />
          <ContextMenuItem
            icon={<Copy />}
            label="Copy"
            shortcut="⌘C"
            disabled={!editorScene || busy}
            onSelect={() => {
              editorScene?.copyAsset(asset.id);
              onClose();
            }}
          />
          <ContextMenuItem
            icon={<ClipboardPaste />}
            label="Paste"
            shortcut="⌘V"
            disabled={!editorScene?.clipboardAsset || busy}
            onSelect={() => {
              if (editorScene) void run(() => editorScene.pasteAsset());
            }}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<ImageUp />}
            label="Replace media..."
            disabled={!editorScene || busy}
            onSelect={() => replaceInput.current?.click()}
          />
          <ContextMenuItem
            icon={asset.visible ? <EyeOff /> : <Eye />}
            label={asset.visible ? "Hide asset" : "Show asset"}
            disabled={busy}
            onSelect={() => perform({ type: "asset.visibility", assetId: asset.id, visible: !asset.visible })}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<ArrowUp />}
            label="Move up"
            disabled={busy || orderIndex < 0 || orderIndex >= orderCount - 1}
            onSelect={() => perform({ type: "asset.move", assetId: asset.id, toIndex: orderIndex + 1 })}
          />
          <ContextMenuItem
            icon={<ArrowDown />}
            label="Move down"
            disabled={busy || orderIndex <= 0}
            onSelect={() => perform({ type: "asset.move", assetId: asset.id, toIndex: orderIndex - 1 })}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<Trash2 />}
            label="Delete asset"
            shortcut="Del"
            dangerTrack
            disabled={busy}
            onSelect={() => perform({ type: "asset.remove", assetId: asset.id })}
          />
          <input
            ref={replaceInput}
            type="file"
            accept="image/*,video/*"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file && editorScene) void run(() => editorScene.replaceAssetMedia(asset.id, file));
            }}
          />
        </>
      ) : target.kind === "effect" && effect && effectRecord && effectDefinition ? (
        <>
          <ContextMenuItem
            icon={<CopyPlus />}
            label="Duplicate effect"
            disabled={busy}
            onSelect={duplicateEffect}
          />
          <ContextMenuItem
            icon={effect.visible ? <EyeOff /> : <Eye />}
            label={effect.visible ? `Stop ${effectDefinition.label}` : `Start ${effectDefinition.label}`}
            disabled={busy}
            onSelect={() => perform({
              type: "effect.update",
              layerId: effectRecord.layer.id,
              effectId: effect.id,
              effect: { ...effect, visible: !effect.visible },
            })}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<ArrowUp />}
            label="Move up"
            disabled={busy || effectOrderIndex < 0 || effectOrderIndex >= effectCount - 1}
            onSelect={() => perform({ type: "effect.move", layerId: effectRecord.layer.id, effectId: effect.id, toIndex: effectOrderIndex + 1 })}
          />
          <ContextMenuItem
            icon={<ArrowDown />}
            label="Move down"
            disabled={busy || effectOrderIndex <= 0}
            onSelect={() => perform({ type: "effect.move", layerId: effectRecord.layer.id, effectId: effect.id, toIndex: effectOrderIndex - 1 })}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<Trash2 />}
            label="Delete effect"
            shortcut="Del"
            dangerTrack
            disabled={busy}
            onSelect={() => perform({ type: "effect.remove", layerId: effectRecord.layer.id, effectId: effect.id })}
          />
        </>
      ) : target.kind === "light" && lightRecord ? (
        <>
          <ContextMenuItem
            icon={<CopyPlus />}
            label="Duplicate light"
            disabled={busy}
            onSelect={duplicateLight}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<Trash2 />}
            label="Delete light"
            shortcut="Del"
            dangerTrack
            disabled={busy}
            onSelect={() => perform({ type: "light.remove", layerId: lightRecord.layer.id, lightIndex: lightRecord.index })}
          />
        </>
      ) : target.kind === "fog" && fogRecord ? (
        <>
          {target.selection.collection === "wall" && isOpenableObstruction(fogKind) ? (
            <ContextMenuItem
              icon={fogRecord.polygon.open ? <DoorClosed /> : <DoorOpen />}
              label={fogRecord.polygon.open ? `Close ${fogKindLabel.toLowerCase()}` : `Open ${fogKindLabel.toLowerCase()}`}
              disabled={busy}
              onSelect={() => perform({
                type: "fog.polygon.update",
                layerId: fogRecord.layer.id,
                collection: target.selection.collection,
                polygonIndex: target.selection.polygonIndex,
                polygon: { ...fogRecord.polygon, kind: fogKind, open: !(fogRecord.polygon.open ?? false) },
              })}
            />
          ) : null}
          <ContextMenuItem
            icon={fogRecord.polygon.visibleOnTable ? <EyeOff /> : <Eye />}
            label={fogRecord.polygon.visibleOnTable ? "Hide on player table" : "Show on player table"}
            disabled={busy}
            onSelect={() => perform({
              type: "fog.polygon.update",
              layerId: fogRecord.layer.id,
              collection: target.selection.collection,
              polygonIndex: target.selection.polygonIndex,
              polygon: { ...fogRecord.polygon, visibleOnTable: !fogRecord.polygon.visibleOnTable },
            })}
          />
          <ContextMenuItem
            icon={<CopyPlus />}
            label={target.selection.collection === "wall" ? `Duplicate ${fogKindLabel.toLowerCase()}` : "Duplicate polygon"}
            disabled={busy}
            onSelect={duplicateFog}
          />
          <MenuSeparator />
          <ContextMenuItem
            icon={<Trash2 />}
            label={target.selection.collection === "wall"
              ? `Delete ${fogKindLabel.toLowerCase()}`
              : target.selection.collection === "fog" ? "Delete fog polygon" : "Delete clear polygon"}
            shortcut="Del"
            dangerTrack
            disabled={busy}
            onSelect={() => perform({
              type: "fog.polygon.remove",
              layerId: fogRecord.layer.id,
              collection: target.selection.collection,
              polygonIndex: target.selection.polygonIndex,
            })}
          />
        </>
      ) : (
        <ContextMenuItem
          icon={<ClipboardPaste />}
          label="Paste"
          shortcut="⌘V"
          disabled={!editorScene?.clipboardAsset || busy}
          onSelect={() => {
            if (editorScene) void run(() => editorScene.pasteAsset());
          }}
        />
      )}
      {error ? (
        <p role="alert" className="m-1 border border-red-300/20 bg-red-500/8 px-2 py-1.5 text-[10px] leading-4 text-red-200 [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : null}
    </div>,
    document.body
  );
}

function ContextMenuItem({
  disabled,
  icon,
  label,
  shortcut,
  dangerTrack = false,
  onSelect,
}: {
  readonly disabled?: boolean;
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly shortcut?: string;
  readonly dangerTrack?: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex h-8 w-full cursor-default items-center gap-2 px-2.5 text-left text-[11px] outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-35",
        dangerTrack
          ? "text-red-200 hover:bg-red-500/12 focus:bg-red-500/12"
          : "text-violet-50 hover:bg-violet-400/14 focus:bg-violet-400/14"
      )}
    >
      <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center [&_svg]:size-3.5">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {shortcut ? <span className="font-mono text-[8px] tracking-wide text-violet-100/30">{shortcut}</span> : null}
    </button>
  );
}

function MenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-violet-300/10" />;
}

function findEffectRecord(scene: SceneDocument, selection: Extract<SceneContextTarget, { readonly kind: "effect" }>["selection"]) {
  const layer = scene.layers.find((candidate) => candidate.id === selection.layerId);
  if (layer?.type !== "effects") return undefined;
  const index = layer.effects.findIndex((effect) => effect.id === selection.effectId);
  if (index < 0) return undefined;
  return { layer, effect: layer.effects[index], index };
}

function findLightRecord(scene: SceneDocument, selection: Extract<SceneContextTarget, { readonly kind: "light" }>["selection"]) {
  const layer = scene.layers.find((candidate) => candidate.id === selection.layerId);
  if (layer?.type !== "fog") return undefined;
  const light = layer.lightSources[selection.lightIndex];
  if (!light) return undefined;
  return { layer, light, index: selection.lightIndex };
}

function findFogRecord(scene: SceneDocument, selection: Extract<SceneContextTarget, { readonly kind: "fog" }>["selection"]) {
  const layer = scene.layers.find((candidate) => candidate.id === selection.layerId);
  if (layer?.type !== "fog") return undefined;
  const polygons = selection.collection === "fog"
    ? layer.fogPolygons
    : selection.collection === "clear"
      ? layer.fogClearPolygons
      : layer.obstructionPolygons;
  const polygon = polygons[selection.polygonIndex];
  if (!polygon) return undefined;
  return { layer, polygon };
}

function fogPolygonFallbackLabel(
  collection: "fog" | "clear" | "wall",
  polygon: FogPolygon,
  index: number
): string {
  const base = collection === "fog"
    ? "Fog polygon"
    : collection === "clear"
      ? "Clear polygon"
      : OBSTRUCTION_KIND_LABELS[polygon.kind ?? "wall"];
  return `${base} ${index + 1}`;
}

function copyName(name: string): string {
  const suffix = " Copy";
  const trimmed = name.trim() || "Copy";
  return `${trimmed.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
}

function offsetPoint(point: GridPoint): GridPoint {
  return { x: point.x + 1, y: point.y + 1 };
}
