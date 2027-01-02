"use client";

import { useRef, useState } from "react";
import { BrickWall, Check, CloudFog, Eraser, Footprints, Grid3X3, ImagePlus, Images, Lightbulb, LocateFixed, Minus, Monitor, MousePointer2, Plus, Redo2, RotateCcw, Undo2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SceneEngine, SceneEngineSnapshot } from "@/engine/scene-engine";
import type { TableSession, TableSessionSnapshot } from "@/engine/table-session";
import { getTableBounds, zoomTableCameraAt } from "@/engine/table-camera";
import type { EditorTool, EffectTool } from "@/features/editor/editor-tool";
import { ensureAssetLayer } from "@/features/editor/editor-tool";
import { AssetThumbnail } from "@/features/editor/asset-thumbnail";
import { EffectPicker } from "@/features/editor/effect-picker";
import { editorEffectDefinition } from "@/features/editor/effect-definitions";
import { useEditorScene } from "@/features/scenes/editor-scene-context";
import type { CampaignAssetItem } from "@/features/scenes/editor-scene-context";
import { cn } from "@/lib/utils";

export function EditorToolbar({
  engine,
  effectTool,
  onEffectToolChange,
  sceneSnapshot,
  session,
  tableSnapshot,
  tool,
  onToolChange,
}: {
  readonly engine: SceneEngine;
  readonly effectTool: EffectTool;
  readonly onEffectToolChange: (tool: EffectTool) => void;
  readonly sceneSnapshot: SceneEngineSnapshot;
  readonly session: TableSession;
  readonly tableSnapshot: TableSessionSnapshot;
  readonly tool: EditorTool;
  readonly onToolChange: (tool: EditorTool) => void;
}) {
  const editorScene = useEditorScene();
  const uploadInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [assetDialogOpen, setAssetDialogOpen] = useState(false);
  const [assetTab, setAssetTab] = useState<"computer" | "campaign">("computer");
  const [dragActive, setDragActive] = useState(false);
  const [libraryItems, setLibraryItems] = useState<readonly CampaignAssetItem[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const openAssetDialog = () => {
    setAssetDialogOpen(true);
    setAssetTab("computer");
    setUploadError(null);
    setLibraryError(null);
    if (!editorScene) return;
    setLibraryLoading(true);
    void editorScene.listCampaignAssets()
      .then((items) => setLibraryItems(items))
      .catch((cause: unknown) => setLibraryError(cause instanceof Error ? cause.message : "Unable to read campaign assets"))
      .finally(() => setLibraryLoading(false));
  };
  const uploadFiles = async (files: readonly File[]) => {
    if (!editorScene || files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const selectedAsset = sceneSnapshot.selectedAssetId
        ? sceneSnapshot.scene.assets.find((asset) => asset.id === sceneSnapshot.selectedAssetId)
        : undefined;
      const selectedLayer = sceneSnapshot.selectedLayerId
        ? sceneSnapshot.scene.layers.find((layer) => layer.id === sceneSnapshot.selectedLayerId && layer.type === "assets")
        : undefined;
      const layerId = selectedAsset?.layerId ?? selectedLayer?.id ?? ensureAssetLayer(engine);
      await editorScene.uploadAssets(files, {
        centerGrid: tableSnapshot.editorCamera.centerGrid,
        heightGrid: tableSnapshot.viewportCss.height / tableSnapshot.editorCamera.cssPixelsPerGrid / 2,
        layerId,
      });
      setAssetDialogOpen(false);
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : "Unable to upload the asset");
    } finally {
      setUploading(false);
    }
  };
  const insertLibraryAsset = async (item: CampaignAssetItem) => {
    if (!editorScene) return;
    setLibraryError(null);
    try {
      const selectedAsset = sceneSnapshot.selectedAssetId
        ? sceneSnapshot.scene.assets.find((asset) => asset.id === sceneSnapshot.selectedAssetId)
        : undefined;
      const selectedLayer = sceneSnapshot.selectedLayerId
        ? sceneSnapshot.scene.layers.find((layer) => layer.id === sceneSnapshot.selectedLayerId && layer.type === "assets")
        : undefined;
      const layerId = selectedAsset?.layerId ?? selectedLayer?.id ?? ensureAssetLayer(engine);
      await editorScene.insertCampaignAsset(item.id, {
        centerGrid: tableSnapshot.editorCamera.centerGrid,
        heightGrid: tableSnapshot.viewportCss.height / tableSnapshot.editorCamera.cssPixelsPerGrid / 2,
        layerId,
      });
      setAssetDialogOpen(false);
    } catch (cause) {
      setLibraryError(cause instanceof Error ? cause.message : "Unable to add this campaign asset");
    }
  };
  const zoomAtCenter = (factor: number) => {
    if (tool !== "table") {
      session.zoomAt(
        { x: tableSnapshot.viewportCss.width / 2, y: tableSnapshot.viewportCss.height / 2 },
        factor
      );
      return;
    }
    const table = sceneSnapshot.scene.table;
    const bounds = getTableBounds(table, tableSnapshot.display);
    engine.dispatch({
      type: "table.camera",
      table: zoomTableCameraAt(
        table,
        tableSnapshot.display,
        { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 },
        factor
      ),
    });
  };

  return (
    <div className="absolute top-3 left-3 z-10 max-w-[calc(100vw-1.5rem)] sm:top-4 sm:left-4">
      <aside aria-label="Editor tools" className="flex max-h-[calc(100svh-5rem)] items-center gap-1 overflow-x-auto overscroll-x-contain border border-violet-300/15 bg-[#100d20]/92 p-1.5 shadow-[0_18px_50px_rgba(0,0,0,0.45)] backdrop-blur-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto">
      {/* Keep the input rendered: Safari and installed PWAs may ignore click() on display:none file inputs. */}
      <input
        ref={uploadInput}
        type="file"
        accept="image/*,video/*"
        multiple
        className="fixed top-0 left-0 -z-10 h-px w-px opacity-0"
        aria-label="Add image or video assets"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          void uploadFiles(files);
        }}
      />
      <ButtonGroup className="shrink-0 sm:flex-col sm:[&>*:not(:first-child)]:border-l">
        <ToolToggle label="Edit assets" pressed={tool === "assets"} onPressedChange={() => onToolChange("assets")} showTooltip={false}><MousePointer2 /></ToolToggle>
        <ToolButton
          label={uploading ? "Adding assets" : "Add asset"}
          disabled={!editorScene || editorScene.status === "loading" || editorScene.status === "conflict" || uploading}
          onClick={openAssetDialog}
        >
          <ImagePlus />
        </ToolButton>
        <ToolToggle label="Draw fog" pressed={tool === "fog"} onPressedChange={() => onToolChange("fog")}><CloudFog /></ToolToggle>
        <ToolToggle label="Clear fog" pressed={tool === "fog-clear"} onPressedChange={() => onToolChange("fog-clear")}><Eraser /></ToolToggle>
        <ToolToggle label="Draw wall" pressed={tool === "wall"} onPressedChange={() => onToolChange("wall")}><BrickWall /></ToolToggle>
        <ToolToggle label="Place light" pressed={tool === "light"} onPressedChange={() => onToolChange("light")}><Lightbulb /></ToolToggle>
        <EffectPicker active={tool === "effects"} effect={effectTool} onSelect={onEffectToolChange} />
        <ToolToggle label="Live play" pressed={tool === "live"} onPressedChange={() => onToolChange("live")}><Footprints /></ToolToggle>
        <ToolToggle label="Edit display view" pressed={tool === "table"} onPressedChange={() => onToolChange("table")}><Monitor /></ToolToggle>
      </ButtonGroup>
      {sceneSnapshot.fogDrawingActive || sceneSnapshot.effectDrawingActive ? (
        <>
          <ToolbarSeparator />
          <ButtonGroup className="shrink-0 sm:flex-col sm:[&>*:not(:first-child)]:border-l [&_[data-slot=tooltip-trigger]]:rounded-none!">
            <ToolButton label={tool === "effects" ? `Finish effect ${editorEffectDefinition(effectTool).geometryNoun}` : tool === "wall" ? "Finish wall" : "Finish fog polygon"} onClick={() => tool === "effects" ? engine.commitActiveEffect() : engine.commitActiveFogPolygon()}><Check /></ToolButton>
            <ToolButton label={tool === "effects" ? `Cancel effect ${editorEffectDefinition(effectTool).geometryNoun}` : tool === "wall" ? "Cancel wall" : "Cancel fog polygon"} onClick={() => engine.cancelActivePreview()}><X /></ToolButton>
          </ButtonGroup>
        </>
      ) : null}
      <ToolbarSeparator />
      <ButtonGroup className="shrink-0 sm:flex-col sm:[&>*:not(:first-child)]:border-l [&_[data-slot=tooltip-trigger]]:rounded-none!">
        <ToolButton label="Undo" shortcut="⌘Z" disabled={!sceneSnapshot.canUndo} onClick={() => engine.undo()}><Undo2 /></ToolButton>
        <ToolButton label="Redo" shortcut="⇧⌘Z" disabled={!sceneSnapshot.canRedo} onClick={() => engine.redo()}><Redo2 /></ToolButton>
      </ButtonGroup>
      <ToolbarSeparator />
      <ButtonGroup className="shrink-0 sm:flex-col sm:[&>*:not(:first-child)]:border-l [&_[data-slot=tooltip-trigger]]:rounded-none!">
        <ToolButton label="Fit table" onClick={() => session.fitTable(sceneSnapshot.scene.table)}><LocateFixed /></ToolButton>
        <ToolButton label="Reset table view" onClick={() => engine.dispatch({
          type: "table.camera",
          table: { ...sceneSnapshot.scene.table, originGrid: { x: 0, y: 0 }, scale: 1 },
        })}><RotateCcw /></ToolButton>
        <Tooltip>
          <TooltipTrigger asChild>
            <Toggle
              aria-label={`Grid ${sceneSnapshot.scene.table.displayGrid ? "on" : "off"}`}
              pressed={sceneSnapshot.scene.table.displayGrid}
              onPressedChange={(pressed) => {
                engine.dispatch({
                  type: "table.camera",
                  table: { ...sceneSnapshot.scene.table, displayGrid: pressed },
                });
              }}
              style={{ borderRadius: 0 }}
              className="size-9 max-sm:size-10 border border-transparent text-violet-100/70 hover:border-violet-300/15 hover:bg-violet-400/10 hover:text-white data-[state=on]:border-violet-300/35 data-[state=on]:bg-gradient-to-br data-[state=on]:from-violet-500/30 data-[state=on]:to-fuchsia-500/20 data-[state=on]:text-violet-50"
            >
              <Grid3X3 />
            </Toggle>
          </TooltipTrigger>
          <TooltipContent side="right" className="rounded-none">Toggle DM and player grid</TooltipContent>
        </Tooltip>
      </ButtonGroup>
      <ToolbarSeparator />
      <ButtonGroup className="shrink-0 sm:flex-col sm:[&>*:not(:first-child)]:border-l [&_[data-slot=tooltip-trigger]]:rounded-none!">
        <ToolButton label={tool === "table" ? "Zoom display view in" : "Zoom in"} onClick={() => zoomAtCenter(1.15)}><Plus /></ToolButton>
        <ToolButton label={tool === "table" ? "Zoom display view out" : "Zoom out"} onClick={() => zoomAtCenter(1 / 1.15)}><Minus /></ToolButton>
      </ButtonGroup>
      </aside>
      <Dialog open={assetDialogOpen} onOpenChange={(open) => {
        setAssetDialogOpen(open);
        if (!open) setDragActive(false);
      }}>
        <DialogContent
          className={cn(
            "max-h-[85svh] sm:max-w-2xl",
            dragActive && "border-violet-300/50 shadow-[0_0_45px_rgba(139,92,246,0.24)]"
          )}
          onDragOver={(event) => {
            if (!editorScene || uploading) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setDragActive(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragActive(false);
            if (!editorScene || uploading) return;
            const files = [...event.dataTransfer.files];
            if (files.length > 0) {
              setAssetTab("computer");
              void uploadFiles(files);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Add assets</DialogTitle>
            <DialogDescription>
              Upload media from your computer or reuse images and videos already in this campaign.
            </DialogDescription>
          </DialogHeader>
          <div role="tablist" aria-label="Asset source" className="mt-4 grid grid-cols-2 border border-violet-300/15 bg-black/25 p-1">
            {([
              { id: "computer", label: "From computer", Icon: ImagePlus },
              { id: "campaign", label: "From campaign", Icon: Images },
            ] as const).map((tab) => {
              const selected = assetTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setAssetTab(tab.id)}
                  className={cn(
                    "flex h-9 cursor-pointer items-center justify-center gap-2 font-mono text-[10px] tracking-[0.08em] uppercase outline-none transition-colors focus-visible:border focus-visible:border-violet-300/60 focus-visible:ring-[3px] focus-visible:ring-violet-300/20",
                    selected
                      ? "bg-violet-400/16 text-violet-50"
                      : "text-violet-100/45 hover:bg-violet-400/6 hover:text-violet-100/70"
                  )}
                >
                  <tab.Icon className="size-3.5" aria-hidden="true" />
                  {tab.label}
                </button>
              );
            })}
          </div>
          {assetTab === "computer" ? (
            <div
              role="tabpanel"
              aria-label="From computer"
              className={cn(
                "mt-3 flex min-h-56 flex-col items-center justify-center gap-3 border border-dashed p-6 text-center transition-colors",
                dragActive ? "border-violet-300/60 bg-violet-400/12" : "border-violet-300/20 bg-black/20"
              )}
            >
              <span className="grid size-12 place-items-center border border-violet-300/20 bg-violet-400/10 text-violet-100/75">
                <ImagePlus className="size-5" aria-hidden="true" />
              </span>
              <div>
                <p className="font-heading text-lg text-amber-50">{dragActive ? "Drop files to add them" : "Drag images or videos here"}</p>
                <p className="mt-1 text-xs leading-5 text-violet-100/50">
                  PNG, JPG, WebP, GIF, AVIF, MP4, or WebM. Multiple files are placed in the selected asset layer.
                </p>
              </div>
              <Button
                type="button"
                disabled={uploading || !editorScene}
                onClick={() => uploadInput.current?.click()}
              >
                {uploading ? "Adding assets..." : "Choose files from computer"}
              </Button>
              {uploadError ? <p role="alert" className="w-full border border-red-300/20 bg-red-500/8 px-2.5 py-2 text-[10px] text-red-200 [overflow-wrap:anywhere]">{uploadError}</p> : null}
            </div>
          ) : (
            <div role="tabpanel" aria-label="From campaign" className="mt-3">
              {libraryError ? <p role="alert" className="mb-2 border border-red-300/20 bg-red-500/8 px-2.5 py-2 text-[10px] text-red-200 [overflow-wrap:anywhere]">{libraryError}</p> : null}
              <div className="grid max-h-[50svh] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                {libraryLoading ? (
                  <p className="col-span-full py-8 text-center text-xs text-violet-100/50">Reading campaign assets...</p>
                ) : libraryItems.length === 0 ? (
                  <p className="col-span-full py-8 text-center text-xs text-violet-100/50">No campaign assets yet. Use the From computer tab to upload one.</p>
                ) : libraryItems.map((item) => {
                  const inScene = sceneSnapshot.scene.assets.some((asset) => asset.id === item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={inScene}
                      aria-label={inScene ? `${item.name} is already in this scene` : `Add ${item.name} from campaign`}
                      onClick={() => void insertLibraryAsset(item)}
                      className="flex min-w-0 items-center gap-2 border border-violet-300/12 bg-black/20 p-2 text-left transition-colors hover:border-violet-300/30 hover:bg-violet-400/8 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <AssetThumbnail assetId={item.id} mediaType={item.type} selected={false} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[9px] tracking-wide text-violet-100/70 uppercase" title={item.name}>{item.name}</span>
                        <span className="mt-0.5 block font-mono text-[8px] text-violet-100/40 uppercase">
                          {item.type} · {item.intrinsicSize.width}×{item.intrinsicSize.height}{inScene ? " · in scene" : ""}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ToolToggle({ children, label, pressed, onPressedChange, showTooltip = true }: {
  readonly children: React.ReactNode;
  readonly label: string;
  readonly pressed: boolean;
  readonly onPressedChange: () => void;
  readonly showTooltip?: boolean;
}) {
  const toggle = (
    <Toggle
      aria-label={label}
      pressed={pressed}
      onPressedChange={onPressedChange}
      style={{ borderRadius: 0 }}
      className="size-9 max-sm:size-10 border border-transparent text-violet-100/60 hover:border-violet-300/20 hover:bg-violet-400/12 hover:text-white data-[state=on]:border-violet-300/50 data-[state=on]:bg-violet-500/35 data-[state=on]:text-white data-[state=on]:shadow-[inset_3px_0_0_#c4b5fd,0_0_14px_rgba(139,92,246,0.35)] data-[state=on]:[&_svg]:stroke-white data-[state=on]:[&_svg]:stroke-[2.5] data-[state=on]:[&_svg]:drop-shadow-[0_0_4px_rgba(221,214,254,0.7)]"
    >
      {children}
    </Toggle>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{toggle}</TooltipTrigger>
      {showTooltip ? <TooltipContent side="right" className="rounded-none">{label}</TooltipContent> : null}
    </Tooltip>
  );
}

function ToolButton({ children, disabled, label, onClick, shortcut }: { readonly children: React.ReactNode; readonly disabled?: boolean; readonly label: string; readonly onClick: () => void; readonly shortcut?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          style={{ borderRadius: 0 }}
          className="max-sm:size-10 border border-transparent text-violet-100/70 hover:border-violet-300/15 hover:bg-violet-400/10 hover:text-white disabled:text-violet-100/30 [&_svg]:size-4"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" className="rounded-none">
        {label}{shortcut ? <Kbd className="ml-1">{shortcut}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}

function ToolbarSeparator() {
  return <Separator orientation="vertical" className="mx-1 h-6 bg-gradient-to-b from-transparent via-violet-300/30 to-transparent sm:mx-0 sm:my-1 sm:h-px sm:w-6 sm:bg-gradient-to-r" />;
}
