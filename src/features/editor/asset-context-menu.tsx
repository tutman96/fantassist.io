"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, ClipboardPaste, Copy, CopyPlus, Eye, EyeOff, ImageUp, Trash2 } from "lucide-react";

import type { SceneCommand, SceneEngine, SceneEngineSnapshot } from "@/engine/scene-engine";
import { useEditorScene } from "@/features/scenes/editor-scene-context";
import { cn } from "@/lib/utils";

export interface AssetContextMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly assetId: string | null;
}

const MENU_WIDTH = 224;

export function AssetContextMenu({
  menu,
  engine,
  sceneSnapshot,
  onClose,
}: {
  readonly menu: AssetContextMenuRequest;
  readonly engine: SceneEngine;
  readonly sceneSnapshot: SceneEngineSnapshot;
  readonly onClose: () => void;
}) {
  const editorScene = useEditorScene();
  const menuRef = useRef<HTMLDivElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asset = menu.assetId
    ? sceneSnapshot.scene.assets.find((candidate) => candidate.id === menu.assetId)
    : undefined;
  const assetLayer = asset
    ? sceneSnapshot.scene.layers.find((layer) => layer.id === asset.layerId && layer.type === "assets")
    : undefined;
  const orderIndex = asset && assetLayer?.type === "assets" ? assetLayer.assetIds.indexOf(asset.id) : -1;
  const orderCount = assetLayer?.type === "assets" ? assetLayer.assetIds.length : 0;
  const estimatedHeight = asset ? 330 : 64;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - estimatedHeight - 8));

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

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={asset ? `${asset.name} actions` : "Canvas actions"}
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
      {asset ? (
        <div className="mb-1 border-b border-violet-300/10 px-2.5 py-2">
          <p className="font-mono text-[9px] tracking-[0.08em] text-violet-100/40 uppercase">Asset</p>
          <p className="mt-0.5 truncate text-[11px] text-violet-50" title={asset.name}>{asset.name}</p>
        </div>
      ) : null}
      {asset ? (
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
            label="Bring forward"
            disabled={busy || orderIndex < 0 || orderIndex >= orderCount - 1}
            onSelect={() => perform({ type: "asset.move", assetId: asset.id, toIndex: orderIndex + 1 })}
          />
          <ContextMenuItem
            icon={<ArrowDown />}
            label="Send backward"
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
