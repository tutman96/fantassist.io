"use client";

import { useEffect, useRef, useState } from "react";
import { BrickWall, CloudFog, Eraser, Eye, EyeOff, Film, GripVertical, ImageIcon, Layers3, Lightbulb, Monitor, MousePointer2, Pencil, Plus, Trash2, Volume2, VolumeX, WandSparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import type { PreviewToken, SceneEngine, SceneEngineSnapshot } from "@/engine/scene-engine";
import type { LightSelection } from "@/engine/scene-engine";
import type { RgbColor, SceneEffect, SceneEnvironment, SceneLayer, SceneLight } from "@/engine/scene-document";
import { EditorPanel, Metric } from "@/features/editor/editor-panel";
import type { EditorTool } from "@/features/editor/editor-tool";
import { CLOUD_PRESETS, editorEffectDefinition } from "@/features/editor/effect-definitions";
import { EffectIcon } from "@/features/editor/effect-icon";
import { AssetThumbnail } from "@/features/editor/asset-thumbnail";
import { AssetCalibrationDialog } from "@/features/editor/asset-calibration-dialog";
import { useEditorScene } from "@/features/scenes/editor-scene-context";

export function WorkspacePanels({
  engine,
  sceneSnapshot,
  tool,
}: {
  readonly engine: SceneEngine;
  readonly sceneSnapshot: SceneEngineSnapshot;
  readonly tool: EditorTool;
}) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layerError, setLayerError] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ readonly layerId: string; readonly edge: "before" | "after" } | null>(null);
  const draggedLayerIdRef = useRef<string | null>(null);
  const editorScene = useEditorScene();
  const asset = sceneSnapshot.scene.assets.find((item) => item.id === sceneSnapshot.selectedAssetId)
    ?? sceneSnapshot.scene.assets[0];
  const assetSelected = asset !== undefined && sceneSnapshot.selectedAssetId === asset.id;
  const fogSelection = sceneSnapshot.selectedFogPolygon;
  const selectedFogLayer = fogSelection
    ? sceneSnapshot.scene.layers.find((layer) => layer.id === fogSelection.layerId && layer.type === "fog")
    : undefined;
  const selectedFogPolygon = selectedFogLayer?.type === "fog" && fogSelection
    ? (fogSelection.collection === "fog" ? selectedFogLayer.fogPolygons : fogSelection.collection === "clear" ? selectedFogLayer.fogClearPolygons : selectedFogLayer.obstructionPolygons)[fogSelection.polygonIndex]
    : undefined;
  const lightSelection = sceneSnapshot.selectedLight;
  const selectedLightLayer = lightSelection
    ? sceneSnapshot.scene.layers.find((layer) => layer.id === lightSelection.layerId && layer.type === "fog")
    : undefined;
  const selectedLight = selectedLightLayer?.type === "fog" && lightSelection ? selectedLightLayer.lightSources[lightSelection.lightIndex] : undefined;
  const effectSelection = sceneSnapshot.selectedEffect;
  const selectedEffectsLayer = effectSelection
    ? sceneSnapshot.scene.layers.find((layer) => layer.id === effectSelection.layerId && layer.type === "effects")
    : undefined;
  const selectedEffect = selectedEffectsLayer?.type === "effects" && effectSelection
    ? selectedEffectsLayer.effects.find((effect) => effect.id === effectSelection.effectId)
    : undefined;
  const selectedEffectDefinition = selectedEffect ? editorEffectDefinition(selectedEffect) : undefined;
  const displayEditing = tool === "table";

  useEffect(() => {
    const media = window.matchMedia("(min-width: 640px)");
    const update = () => {
      setInspectorOpen(media.matches);
      setLayersOpen(media.matches);
    };
    queueMicrotask(update);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const revealInspector = () => {
    if (window.matchMedia("(max-width: 639px)").matches) {
      setLayersOpen(false);
      setInspectorOpen(true);
    }
  };
  const handleInspectorOpenChange = (open: boolean) => {
    setInspectorOpen(open);
    if (open && window.matchMedia("(max-width: 639px)").matches) setLayersOpen(false);
  };
  const handleLayersOpenChange = (open: boolean) => {
    setLayersOpen(open);
    if (open && window.matchMedia("(max-width: 639px)").matches) setInspectorOpen(false);
  };

  return (
    <div className="contents sm:pointer-events-none sm:absolute sm:inset-y-4 sm:right-4 sm:z-10 sm:flex sm:w-[19rem] sm:flex-col sm:gap-4">
      <EditorPanel
        open={inspectorOpen}
        onOpenChange={handleInspectorOpenChange}
        eyebrow="Inspector"
        title={displayEditing ? "Scene environment" : assetSelected ? asset.name : selectedEffect ? selectedEffect.name : selectedLight && lightSelection ? (selectedLight.name?.trim() || `Light ${lightSelection.lightIndex + 1}`) : selectedFogPolygon && fogSelection ? (selectedFogPolygon.name?.trim() || `${fogSelection.collection === "fog" ? "Fog" : fogSelection.collection === "clear" ? "Clear" : "Wall"} ${fogSelection.collection === "wall" ? "" : "polygon "}${fogSelection.polygonIndex + 1}`) : sceneSnapshot.scene.name}
        detail={displayEditing ? `Display view · revision ${sceneSnapshot.revision}` : assetSelected ? `${asset.type === "video" ? "Video" : "Image"} · revision ${sceneSnapshot.revision}` : selectedEffect && selectedEffectDefinition ? `${selectedEffectDefinition.label} ${selectedEffectDefinition.geometryNoun} · ${selectedEffect.kind === "portal" ? `radius ${selectedEffect.radius.toFixed(1)}` : `${selectedEffect.vertices.length} points`} · revision ${sceneSnapshot.revision}` : selectedLight ? `Colored light · revision ${sceneSnapshot.revision}` : selectedFogPolygon ? `${selectedFogPolygon.vertices.length} points · revision ${sceneSnapshot.revision}` : `${sceneSnapshot.scene.assets.length} asset${sceneSnapshot.scene.assets.length === 1 ? "" : "s"} · ${sceneSnapshot.scene.layers.length} layer${sceneSnapshot.scene.layers.length === 1 ? "" : "s"}`}
        icon={displayEditing ? <Monitor /> : assetSelected ? asset.type === "video" ? <Film /> : <ImageIcon /> : selectedEffect ? <EffectIcon effect={selectedEffect.kind} /> : selectedLight ? <Lightbulb /> : selectedFogPolygon ? fogSelection?.collection === "wall" ? <BrickWall /> : <CloudFog /> : <MousePointer2 />}
        className="top-20 right-3 left-3 max-h-[55%] sm:pointer-events-auto sm:relative sm:top-auto sm:right-auto sm:left-auto sm:flex sm:max-h-[55%] sm:w-full sm:shrink-0 sm:flex-col"
        contentClassName="max-h-[calc(55svh-5rem)] sm:h-full sm:max-h-none"
      >
        {displayEditing ? (
          <SceneEnvironmentInspector engine={engine} environment={sceneSnapshot.scene.environment} />
        ) : assetSelected ? (
          <AssetInspector
            engine={engine}
            sceneSnapshot={sceneSnapshot}
          />
        ) : selectedEffect && effectSelection ? (
          <EffectInspector key={`${effectSelection.layerId}:${effectSelection.effectId}:${sceneSnapshot.revision}`} engine={engine} selection={effectSelection} effect={selectedEffect} />
        ) : selectedLight && lightSelection ? (
          <LightInspector key={`${lightSelection.layerId}:${lightSelection.lightIndex}:${sceneSnapshot.revision}`} engine={engine} selection={lightSelection} light={selectedLight} />
        ) : selectedFogPolygon && fogSelection ? (
          <FogPolygonInspector engine={engine} selection={fogSelection} polygon={selectedFogPolygon} />
        ) : (
          <SceneInspector engine={engine} sceneSnapshot={sceneSnapshot} />
        )}
      </EditorPanel>

      <EditorPanel
        open={layersOpen}
        onOpenChange={handleLayersOpenChange}
        eyebrow="Layer stack"
        title="Scene layers"
        detail={`${sceneSnapshot.scene.layers.length} layer${sceneSnapshot.scene.layers.length === 1 ? "" : "s"}`}
        icon={<Layers3 />}
        triggerPosition="bottom"
        className="right-3 bottom-3 left-3 max-h-[45%] sm:pointer-events-auto sm:relative sm:right-auto sm:bottom-auto sm:left-auto sm:mt-auto sm:flex sm:min-h-0 sm:w-full sm:flex-col sm:max-h-none"
        contentClassName="max-h-[calc(45svh-5rem)] sm:h-full sm:max-h-none"
      >
        <div className="p-2">
          <div className="mb-1 flex items-center justify-between px-1">
            <p className="font-mono text-[9px] font-medium tracking-[0.12em] text-violet-100/60 uppercase">Content</p>
            <LayerTypePicker
              disabled={!editorScene || editorScene.status === "prototype" || editorScene.status === "loading" || editorScene.status === "conflict"}
              onSelect={(type) => {
                try {
                  if (type === "assets") editorScene?.createAssetLayer();
                  else if (type === "fog") editorScene?.createFogLayer();
                  else editorScene?.createEffectsLayer();
                  setLayerError(null);
                  return true;
                } catch (cause) {
                  setLayerError(cause instanceof Error ? cause.message : "Unable to create the layer");
                  return false;
                }
              }}
            />
          </div>
          <p className="mb-2 px-1 text-[9px] leading-4 text-violet-100/40">Drag layers or use the arrow keys to reorder. Layers higher in this list render on top; place an Effects layer below Fog to have fog occlude it.</p>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
            {[...sceneSnapshot.scene.layers].reverse().map((layer) => (
              <div
                key={layer.id}
                className="relative min-w-0 border-t border-violet-300/8 first:border-t-0"
                data-visible={layer.visible}
                onDragOver={(event) => {
                  const draggedId = draggedLayerIdRef.current;
                  if (!draggedId || draggedId === layer.id) return;
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  setDropTarget({
                    layerId: layer.id,
                    edge: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after",
                  });
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const draggedId = draggedLayerIdRef.current;
                  if (draggedId) {
                    const bounds = event.currentTarget.getBoundingClientRect();
                    moveLayerByDrop(engine, sceneSnapshot, draggedId, {
                      layerId: layer.id,
                      edge: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after",
                    });
                  }
                  draggedLayerIdRef.current = null;
                  setDropTarget(null);
                }}
              >
                {dropTarget?.layerId === layer.id ? (
                  <span className={`pointer-events-none absolute inset-x-1 z-20 h-0.5 bg-violet-300 shadow-[0_0_8px_rgba(196,181,253,0.8)] ${dropTarget.edge === "before" ? "top-0" : "bottom-0"}`} />
                ) : null}
                <LayerHeader
                  engine={engine}
                  layer={layer}
                  layerIndex={sceneSnapshot.scene.layers.findIndex((candidate) => candidate.id === layer.id)}
                  layerCount={sceneSnapshot.scene.layers.length}
                  selectedLayerId={sceneSnapshot.selectedLayerId}
                  onDragStart={() => { draggedLayerIdRef.current = layer.id; }}
                  onDragEnd={() => {
                    draggedLayerIdRef.current = null;
                    setDropTarget(null);
                  }}
                />
                {layer.type === "assets" ? [...layer.assetIds].reverse().map((assetId) => {
                  const layerAsset = sceneSnapshot.scene.assets.find((candidate) => candidate.id === assetId);
                  if (!layerAsset) return null;
                  const selected = sceneSnapshot.selectedAssetId === layerAsset.id;
                  return (
                    <div
                      key={layerAsset.id}
                      className={`flex items-center gap-1 border border-transparent pr-4 transition-colors [&_[data-slot=button]]:hover:bg-transparent ${selected ? "border-violet-300/25 bg-gradient-to-r from-violet-500/16 to-fuchsia-500/8" : "hover:border-violet-300/12 hover:bg-violet-400/5"}`}
                      data-visible={layerAsset.visible && layer.visible}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        aria-pressed={selected}
                        onClick={() => {
                          engine.dispatch({ type: "selection.set", assetId: layerAsset.id });
                          revealInspector();
                        }}
                        className="group/layer min-h-10 min-w-0 flex-1 justify-start gap-2.5 px-2 py-1.5 text-left opacity-45 hover:bg-transparent data-[visible=true]:opacity-100"
                        data-visible={layerAsset.visible && layer.visible}
                      >
                        <AssetThumbnail assetId={layerAsset.mediaId} mediaType={layerAsset.type} selected={selected} />
                        <span className="min-w-0 flex-1 truncate font-mono text-[9px] tracking-wide text-violet-100/60 uppercase" title={layerAsset.name}>{layerAsset.name}</span>
                      </Button>
                      <LayerIconButton
                        label={layerAsset.visible ? `Hide ${layerAsset.name}` : `Show ${layerAsset.name}`}
                        onClick={() => engine.dispatch({ type: "asset.visibility", assetId: layerAsset.id, visible: !layerAsset.visible })}
                      >
                        {layerAsset.visible ? <Eye /> : <EyeOff />}
                      </LayerIconButton>
                      <LayerIconButton
                        label={`Delete ${layerAsset.name}`}
                        onClick={() => engine.dispatch({ type: "asset.remove", assetId: layerAsset.id })}
                      >
                        <Trash2 />
                      </LayerIconButton>
                    </div>
                  );
                }) : layer.type === "effects" ? (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 pb-1">
                    {layer.effects.map((effect) => {
                      const selected = sceneSnapshot.selectedEffect?.layerId === layer.id && sceneSnapshot.selectedEffect.effectId === effect.id;
                      return (
                        <div key={effect.id} className={`flex min-h-8 items-center gap-1 border border-transparent pr-4 pl-7 text-[9px] transition-colors ${selected ? "border-cyan-300/20 bg-gradient-to-r from-cyan-500/14 to-blue-500/8" : "hover:border-cyan-300/10 hover:bg-cyan-400/5"}`}>
                           <EffectIcon effect={effect.kind} className={editorEffectDefinition(effect).iconClassName} aria-hidden="true" />
                          <Button
                            type="button"
                            variant="ghost"
                            aria-pressed={selected}
                            onClick={() => {
                              engine.dispatch({ type: "effect.selection.set", selection: { layerId: layer.id, effectId: effect.id } });
                              revealInspector();
                            }}
                            className="max-sm:h-9 h-7 min-w-0 flex-1 justify-start px-1 font-mono text-[9px] tracking-wide text-violet-100/60 uppercase hover:bg-transparent aria-pressed:text-cyan-100"
                          >
                            <span className="truncate">{effect.name} · {effect.kind === "portal" ? `r ${effect.radius.toFixed(1)}` : `${effect.vertices.length} points`}</span>
                          </Button>
                          <LayerIconButton
                            label={effect.visible ? `Hide ${effect.name}` : `Show ${effect.name}`}
                            onClick={() => engine.dispatch({
                              type: "effect.update",
                              layerId: layer.id,
                              effectId: effect.id,
                              effect: { ...effect, visible: !effect.visible },
                            })}
                          >
                            {effect.visible ? <Eye /> : <EyeOff />}
                          </LayerIconButton>
                          <LayerIconButton
                            label={`Delete ${effect.name}`}
                            onClick={() => engine.dispatch({ type: "effect.remove", layerId: layer.id, effectId: effect.id })}
                          >
                            <Trash2 />
                          </LayerIconButton>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 pb-1">
                    {layer.lightSources.map((light, index) => {
                      const selected = sceneSnapshot.selectedLight?.layerId === layer.id && sceneSnapshot.selectedLight.lightIndex === index;
                      return (
                        <div key={`light-${index}`} className={`flex min-h-8 items-center gap-1 border border-transparent pr-4 pl-7 text-[9px] transition-colors ${selected ? "border-violet-300/25 bg-gradient-to-r from-violet-500/16 to-fuchsia-500/8" : "hover:border-violet-300/10 hover:bg-violet-400/5"}`}>
                           <Lightbulb className="size-3" style={{ color: rgbHex(light.color) }} />
                           <Button type="button" variant="ghost" aria-pressed={selected} onClick={() => {
                             engine.dispatch({ type: "light.selection.set", selection: { layerId: layer.id, lightIndex: index } });
                             revealInspector();
                           }} className="max-sm:h-9 h-7 min-w-0 flex-1 justify-start px-1 font-mono text-[9px] tracking-wide text-violet-100/60 uppercase hover:bg-transparent aria-pressed:text-violet-100">
                              <span className="truncate">{light.name?.trim() || `Light ${index + 1}`} · {formatFeet(light.dimLightDistance)} ft</span>
                           </Button>
                          <LayerIconButton label={`Delete light ${index + 1}`} onClick={() => engine.dispatch({ type: "light.remove", layerId: layer.id, lightIndex: index })}><Trash2 /></LayerIconButton>
                        </div>
                      );
                    })}
                    {([
                      ...layer.obstructionPolygons.map((polygon, index) => ({ polygon, index, collection: "wall" as const })),
                      ...layer.fogPolygons.map((polygon, index) => ({ polygon, index, collection: "fog" as const })),
                      ...layer.fogClearPolygons.map((polygon, index) => ({ polygon, index, collection: "clear" as const })),
                    ]).map(({ polygon, index, collection }) => {
                      const selected = sceneSnapshot.selectedFogPolygon?.layerId === layer.id && sceneSnapshot.selectedFogPolygon.collection === collection && sceneSnapshot.selectedFogPolygon.polygonIndex === index;
                      return (
                        <div
                          key={`${collection}-${index}`}
                          className={`flex min-h-8 items-center gap-1 border border-transparent pr-4 pl-7 text-[9px] text-violet-100/60 transition-colors [&_[data-slot=button]]:hover:bg-transparent ${selected ? "border-violet-300/25 bg-gradient-to-r from-violet-500/16 to-fuchsia-500/8" : "hover:border-violet-300/10 hover:bg-violet-400/5"}`}
                        >
                          {collection === "fog" ? <CloudFog className="size-3 text-fuchsia-200/65" /> : collection === "clear" ? <Eraser className="size-3 text-sky-200/65" /> : <BrickWall className="size-3 text-amber-200/65" />}
                          <Button
                            type="button"
                            variant="ghost"
                            aria-pressed={selected}
                            onClick={() => {
                              engine.dispatch({ type: "fog.selection.set", selection: { layerId: layer.id, collection, polygonIndex: index } });
                              revealInspector();
                            }}
                            className="max-sm:h-9 h-7 min-w-0 flex-1 justify-start px-1 font-mono text-[9px] tracking-wide text-violet-100/60 uppercase hover:bg-transparent aria-pressed:text-violet-100"
                          >
                            <span className="truncate">{polygon.name?.trim() || `${collection === "fog" ? "Fog" : collection === "clear" ? "Clear" : "Wall"} ${index + 1}`} · {polygon.vertices.length} points</span>
                          </Button>
                          <LayerIconButton
                            label={polygon.visibleOnTable ? "Hide polygon on table" : "Show polygon on table"}
                            onClick={() => engine.dispatch({
                              type: "fog.polygon.update",
                              layerId: layer.id,
                              collection,
                              polygonIndex: index,
                              polygon: { ...polygon, visibleOnTable: !polygon.visibleOnTable },
                            })}
                          >
                            {polygon.visibleOnTable ? <Eye /> : <EyeOff />}
                          </LayerIconButton>
                          <LayerIconButton
                            label={`Delete ${collection} polygon ${index + 1}`}
                            onClick={() => engine.dispatch({ type: "fog.polygon.remove", layerId: layer.id, collection, polygonIndex: index })}
                          >
                            <Trash2 />
                          </LayerIconButton>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
          {layerError ? <p role="alert" className="mt-1.5 px-1 text-[10px] text-red-300 [overflow-wrap:anywhere]">{layerError}</p> : null}
        </div>
      </EditorPanel>
    </div>
  );
}

function LayerTypePicker({ disabled, onSelect }: {
  readonly disabled: boolean;
  readonly onSelect: (type: SceneLayer["type"]) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const options = [
    { type: "assets", label: "Assets layer", Icon: ImageIcon },
    { type: "fog", label: "Fog layer", Icon: CloudFog },
    { type: "effects", label: "Effects layer", Icon: WandSparkles },
  ] as const;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label="Add layer" title="Add layer">
          <Plus aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="left" align="start" collisionPadding={12} className="w-44 rounded-none border-violet-300/20 bg-[#100d20] p-1.5 text-violet-50">
        <p className="px-2 py-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/45 uppercase">Choose layer type</p>
        {options.map((option) => (
          <Button
            key={option.type}
            type="button"
            variant="ghost"
            onClick={() => {
              if (onSelect(option.type)) setOpen(false);
            }}
            className="w-full justify-start text-xs text-violet-100/75"
          >
            <option.Icon aria-hidden="true" /> {option.label}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function LayerHeader({ engine, layer, layerIndex, layerCount, selectedLayerId, onDragStart, onDragEnd }: {
  readonly engine: SceneEngine;
  readonly layer: SceneLayer;
  readonly layerIndex: number;
  readonly layerCount: number;
  readonly selectedLayerId: string | null;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
}) {
  const selected = selectedLayerId === layer.id;
  const selectedClass = layer.type === "fog"
    ? "border-fuchsia-300/15 bg-fuchsia-400/10"
    : layer.type === "effects"
      ? "border-cyan-300/20 bg-cyan-400/10"
      : "border-violet-300/25 bg-violet-400/12";
  const idleClass = layer.type === "fog"
    ? "hover:border-violet-300/10 hover:bg-violet-400/5"
    : layer.type === "effects"
      ? "border-cyan-300/8 bg-cyan-400/3 hover:border-cyan-300/15"
      : "hover:border-violet-300/12 hover:bg-violet-400/5";
  return (
    <div className={`flex items-center gap-2 border py-1.5 pr-4 pl-2 transition-colors ${layer.type === "fog" ? "[&_[data-slot=button]]:hover:bg-transparent " : ""}${selected ? selectedClass : idleClass}`}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        draggable
        aria-label={`Reorder ${layer.name}`}
        title={`Drag to reorder ${layer.name}; use Arrow Up or Arrow Down from the keyboard`}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", layer.id);
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" && layerIndex < layerCount - 1) {
            event.preventDefault();
            engine.dispatch({ type: "layer.move", layerId: layer.id, toIndex: layerIndex + 1 });
          } else if (event.key === "ArrowDown" && layerIndex > 0) {
            event.preventDefault();
            engine.dispatch({ type: "layer.move", layerId: layer.id, toIndex: layerIndex - 1 });
          }
        }}
        className="-ml-1 self-center cursor-grab text-violet-100/40 hover:text-violet-100 active:cursor-grabbing [&_svg]:size-3.5 [&_svg]:-translate-y-px"
      >
        <GripVertical aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-pressed={selected}
        onClick={() => engine.dispatch({ type: "layer.select", layerId: layer.id })}
        className={`max-sm:h-9 h-7 min-w-0 flex-1 justify-start px-1 text-[11px] font-medium hover:bg-transparent aria-pressed:text-fuchsia-100 ${layer.visible ? "text-violet-50/80" : "text-violet-100/35"} ${layer.type === "assets" ? "aria-pressed:text-violet-100" : layer.type === "effects" ? "aria-pressed:text-cyan-100" : ""}`}
        title={`Select ${layer.name}`}
      >
        <span className="truncate">{layer.name}</span>
      </Button>
      <span className="w-11 shrink-0 font-mono text-[8px] text-violet-100/45 uppercase">{layer.type}</span>
      <span className="flex shrink-0 items-center gap-1">
        <RenameDialog
          subject="layer"
          currentName={layer.name}
          onRename={(name) => engine.dispatch({ type: "layer.rename", layerId: layer.id, name })}
          trigger={<LayerIconButton label={`Rename ${layer.name}`}><Pencil /></LayerIconButton>}
        />
        <LayerIconButton
          label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
          onClick={() => engine.dispatch({ type: "layer.visibility", layerId: layer.id, visible: !layer.visible })}
        >
          {layer.visible ? <Eye /> : <EyeOff />}
        </LayerIconButton>
        <LayerIconButton label={`Delete ${layer.name}`} onClick={() => engine.dispatch({ type: "layer.remove", layerId: layer.id })}><Trash2 /></LayerIconButton>
      </span>
    </div>
  );
}

function LayerIconButton({
  children,
  disabled,
  label,
  onClick,
}: {
  readonly children: React.ReactNode;
  readonly disabled?: boolean;
  readonly label: string;
  readonly onClick?: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="max-sm:size-8 text-violet-100/50 hover:text-white [&_svg]:size-3"
    >
      {children}
    </Button>
  );
}

function moveLayerByDrop(
  engine: SceneEngine,
  snapshot: SceneEngineSnapshot,
  layerId: string,
  target: { readonly layerId: string; readonly edge: "before" | "after" }
) {
  const visualOrder = snapshot.scene.layers.map((layer) => layer.id).reverse();
  const withoutDragged = visualOrder.filter((id) => id !== layerId);
  const targetIndex = withoutDragged.indexOf(target.layerId);
  if (targetIndex < 0) return;
  withoutDragged.splice(targetIndex + (target.edge === "after" ? 1 : 0), 0, layerId);
  const toIndex = [...withoutDragged].reverse().indexOf(layerId);
  engine.dispatch({ type: "layer.move", layerId, toIndex });
}

function AssetInspector({ engine, sceneSnapshot }: { readonly engine: SceneEngine; readonly sceneSnapshot: SceneEngineSnapshot }) {
  const asset = sceneSnapshot.scene.assets.find((item) => item.id === sceneSnapshot.selectedAssetId)
    ?? sceneSnapshot.scene.assets[0];
  return (
    <div className="p-2.5">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        <Metric label="Position" value={`${asset.transform.x.toFixed(2)}, ${asset.transform.y.toFixed(2)}`} />
        <Metric label="Size" value={`${asset.transform.width.toFixed(2)} × ${asset.transform.height.toFixed(2)}`} />
        <Metric label="Rotation" value={`${asset.transform.rotation.toFixed(1)}°`} />
        <Metric label="Media" value={asset.type === "video" ? "Video" : "Image"} />
        <Metric label="Revision" value={String(sceneSnapshot.revision)} />
      </div>
      <Separator className="my-2 bg-violet-300/10" />
      <div className="space-y-1 text-[10px] leading-5 text-violet-100/60">
        <p><Kbd className="mr-1 h-4 min-w-4 rounded-none bg-violet-400/10 text-[9px] text-violet-200/75">Shift</Kbd> preserves ratio from a corner.</p>
        <p><Kbd className="mr-1 h-4 min-w-4 rounded-none bg-violet-400/10 text-[9px] text-violet-200/75">Alt</Kbd> mirrors resize around the center.</p>
        <p>Rotation captures 45° increments within a 5° window.</p>
        <p>Asset origin snaps to the grid while the grid is visible.</p>
      </div>
      {asset.type === "video" ? (
        <>
          <Separator className="my-2 bg-violet-300/10" />
          <VideoAudioControl key={`${asset.id}:${asset.volume ?? 1}`} assetId={asset.id} engine={engine} volume={asset.volume ?? 1} />
        </>
      ) : null}
      <Separator className="my-2 bg-violet-300/10" />
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          variant="outline"
          onClick={() => engine.dispatch({ type: "asset.visibility", assetId: asset.id, visible: !asset.visible })}
          className="col-span-2 h-8 text-[10px]"
        >
          {asset.visible ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          {asset.visible ? "Hide selected asset" : "Show selected asset"}
        </Button>
        <Button disabled variant="outline" className="h-8 text-[10px]">Replace media</Button>
        <AssetCalibrationDialog asset={asset} engine={engine} />
        <Button variant="destructive" className="col-span-2 h-8 w-full text-[10px]" onClick={() => engine.dispatch({ type: "asset.remove", assetId: asset.id })}><Trash2 aria-hidden="true" /> Delete selected asset</Button>
      </div>
    </div>
  );
}

function VideoAudioControl({ assetId, engine, volume }: {
  readonly assetId: string;
  readonly engine: SceneEngine;
  readonly volume: number;
}) {
  const [draft, setDraft] = useState(volume);
  const commit = (next: number) => {
    const result = engine.dispatch({ type: "asset.volume", assetId, volume: next });
    if (!result.ok) setDraft(volume);
  };
  const muted = draft <= 0;
  return (
    <fieldset className="space-y-1.5 rounded-none border border-violet-300/12 bg-black/15 p-2">
      <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Video audio</legend>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={muted ? "Unmute video" : "Mute video"}
          title={muted ? "Unmute video" : "Mute video"}
          onClick={() => {
            const next = muted ? 1 : 0;
            setDraft(next);
            commit(next);
          }}
          className="text-violet-100/75"
        >
          {muted ? <VolumeX /> : <Volume2 />}
        </Button>
        <input
          aria-label="Video volume"
          type="range"
          min="0"
          max="100"
          step="1"
          value={Math.round(draft * 100)}
          onChange={(event) => setDraft(Number(event.currentTarget.value) / 100)}
          onPointerUp={(event) => commit(Number(event.currentTarget.value) / 100)}
          onKeyUp={(event) => {
            if (isRangeChangeKey(event.key)) commit(Number(event.currentTarget.value) / 100);
          }}
          onBlur={(event) => commit(Number(event.currentTarget.value) / 100)}
          className="h-3 min-w-0 flex-1 cursor-ew-resize accent-sky-300"
        />
        <span className="w-8 text-right font-mono text-[9px] text-violet-100/55">{Math.round(draft * 100)}%</span>
      </div>
      <p className="text-[9px] leading-4 text-violet-100/45">Plays on the player table. Editor previews stay muted.</p>
    </fieldset>
  );
}

function EffectInspector({ effect, engine, selection }: {
  readonly engine: SceneEngine;
  readonly effect: SceneEffect;
  readonly selection: NonNullable<SceneEngineSnapshot["selectedEffect"]>;
}) {
  const [draft, setDraft] = useState(effect);
  const previewToken = useRef<PreviewToken | null>(null);
  const beginPreview = () => {
    if (previewToken.current) return;
    const layer = engine.getCommittedSnapshot().scene.layers.find((candidate) => candidate.id === selection.layerId);
    const current = layer?.type === "effects" ? layer.effects.find((effect) => effect.id === selection.effectId) : undefined;
    if (current) previewToken.current = engine.beginPreview({ type: "effect.update", layerId: selection.layerId, effectId: selection.effectId, effect: current });
  };
  const update = (next: SceneEffect) => {
    beginPreview();
    setDraft(next);
    if (previewToken.current) engine.updatePreview(previewToken.current, {
      type: "effect.update",
      layerId: selection.layerId,
      effectId: selection.effectId,
      effect: next,
    });
  };
  const commit = () => {
    if (!previewToken.current) return;
    engine.commitPreview(previewToken.current);
    previewToken.current = null;
  };
  useEffect(() => () => {
    if (previewToken.current) engine.cancelPreview(previewToken.current);
  }, [engine]);
  const hsl = rgbToHsl(draft.color);
  const definition = editorEffectDefinition(draft);
  const updateHsl = (next: Partial<typeof hsl>) => update({ ...draft, color: hslToRgb({ ...hsl, ...next }) });

  return (
    <div className="space-y-3 p-2.5">
      <fieldset className="space-y-2 border border-cyan-300/12 bg-cyan-950/10 p-2">
        <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-cyan-100/60 uppercase">{definition.label}</legend>
        {definition.controls.map((control) => {
          if (control.kind === "range") {
            const value = control.read(draft);
            return <EffectRangeSlider key={control.label} label={control.label} value={value} min={control.min} max={control.max} step={control.step} minGap={control.minGap} display={control.display(value)} onStart={beginPreview} onCommit={commit} onChange={(next) => update(control.write(draft, next))} />;
          }
          if (control.kind === "toggle") {
            const value = control.read(draft);
            return <EffectToggleControl key={control.label} label={control.label} value={value} onLabel={control.onLabel} offLabel={control.offLabel} onChange={(next) => { update(control.write(draft, next)); queueMicrotask(commit); }} />;
          }
          const value = control.read(draft);
          return <EffectSlider key={control.label} label={control.label} value={value} min={control.min} max={control.max} step={control.step} display={control.display(value)} onStart={beginPreview} onCommit={commit} onChange={(next) => update(control.write(draft, next))} />;
        })}
        <EffectSlider label="Opacity" value={draft.opacity * 100} min={1} max={100} step={1} display={`${Math.round(draft.opacity * 100)}%`} onStart={beginPreview} onCommit={commit} onChange={(opacity) => update({ ...draft, opacity: opacity / 100 })} />
      </fieldset>
      <fieldset className="space-y-2 border border-violet-300/12 bg-black/15 p-2">
        <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Color · {rgbHex(draft.color).toUpperCase()}</legend>
        <ColorSlider label="Hue" value={hsl.h} min={0} max={360} background="linear-gradient(to right,#f43f5e,#f59e0b,#eab308,#22c55e,#06b6d4,#3b82f6,#8b5cf6,#ec4899,#f43f5e)" onStart={beginPreview} onCommit={commit} onChange={(h) => updateHsl({ h })} />
        <ColorSlider label="Saturation" value={hsl.s} min={0} max={100} background={`linear-gradient(to right,hsl(${hsl.h} 0% ${hsl.l}%),hsl(${hsl.h} 100% ${hsl.l}%))`} onStart={beginPreview} onCommit={commit} onChange={(s) => updateHsl({ s })} />
        <ColorSlider label="Lightness" value={hsl.l} min={0} max={100} background={`linear-gradient(to right,#000,hsl(${hsl.h} ${hsl.s}% 50%),#fff)`} onStart={beginPreview} onCommit={commit} onChange={(l) => updateHsl({ l })} />
      </fieldset>
      {draft.kind === "cloud" ? (
        <div className="grid grid-cols-4 gap-1">
          {CLOUD_PRESETS.map((preset) => (
            <Button key={preset.name} type="button" variant="outline" onClick={() => {
              update({ ...draft, ...preset.effect });
              queueMicrotask(commit);
            }} className="h-8 px-1 text-[9px]">
              {preset.name}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Button
          type="button"
          variant="outline"
          onClick={() => engine.dispatch({ type: "effect.update", layerId: selection.layerId, effectId: selection.effectId, effect: { ...effect, visible: !effect.visible } })}
          className="h-8 text-[10px]"
        >
          {effect.visible ? <EyeOff /> : <Eye />} {effect.visible ? `Stop ${definition.label}` : `Start ${definition.label}`}
        </Button>
        <Button type="button" variant="destructive" onClick={() => engine.dispatch({ type: "effect.remove", layerId: selection.layerId, effectId: selection.effectId })} className="h-8 text-[10px]"><Trash2 /> Delete {definition.label}</Button>
      </div>
    </div>
  );
}

function EffectSlider({ display, label, max, min, onChange, onCommit, onStart, step, value }: {
  readonly display: string;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly onChange: (value: number) => void;
  readonly onCommit: () => void;
  readonly onStart: () => void;
  readonly step: number;
  readonly value: number;
}) {
  return (
    <label className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span className="flex justify-between"><span>{label}</span><span className="text-cyan-100/65">{display}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onPointerDown={onStart} onPointerUp={onCommit} onPointerCancel={onCommit} onBlur={onCommit} onKeyDown={(event) => { if (isRangeChangeKey(event.key)) onStart(); }} onKeyUp={(event) => { if (isRangeChangeKey(event.key)) onCommit(); }} onChange={(event) => onChange(Number(event.currentTarget.value))} className="h-3 w-full cursor-ew-resize accent-cyan-300" />
    </label>
  );
}

function EffectToggleControl({ label, offLabel, onLabel, onChange, value }: {
  readonly label: string;
  readonly offLabel: string;
  readonly onLabel: string;
  readonly onChange: (value: boolean) => void;
  readonly value: boolean;
}) {
  return (
    <div className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={label}
        onClick={() => onChange(!value)}
        className="grid h-6 w-full cursor-pointer grid-cols-2 overflow-hidden border border-white/10 bg-black/25 text-[9px] tracking-[0.06em] outline-none focus-visible:border-cyan-300/60 focus-visible:ring-[3px] focus-visible:ring-cyan-300/20"
      >
        <span className={`flex items-center justify-center transition-colors ${value ? "bg-cyan-300/15 text-cyan-100" : "text-violet-100/35 hover:text-violet-100/60"}`}>{onLabel}</span>
        <span className={`flex items-center justify-center border-l border-white/10 transition-colors ${!value ? "bg-cyan-300/15 text-cyan-100" : "text-violet-100/35 hover:text-violet-100/60"}`}>{offLabel}</span>
      </button>
    </div>
  );
}

function EffectRangeSlider({ display, label, max, min, minGap, onChange, onCommit, onStart, step, value }: {
  readonly display: string;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly minGap: number;
  readonly onChange: (value: readonly [number, number]) => void;
  readonly onCommit: () => void;
  readonly onStart: () => void;
  readonly step: number;
  readonly value: readonly [number, number];
}) {
  const [low, high] = value;
  const span = Math.max(max - min, 1);
  const lowPercent = Math.max(0, Math.min(100, ((low - min) / span) * 100));
  const highPercent = Math.max(0, Math.min(100, ((high - min) / span) * 100));
  const inputClassName = "pointer-events-none absolute inset-0 h-3 w-full cursor-ew-resize appearance-none bg-transparent [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-cyan-300 [&::-moz-range-track]:h-3 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-3 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-0 [&::-webkit-slider-thumb]:bg-cyan-300";
  const handleKey = (event: React.KeyboardEvent<HTMLInputElement>, start: boolean) => {
    if (!isRangeChangeKey(event.key)) return;
    if (start) onStart();
    else onCommit();
  };
  return (
    <div className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span className="flex justify-between"><span>{label}</span><span className="text-cyan-100/65">{display}</span></span>
      <div className="relative h-3 w-full">
        <div className="absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full bg-white/10" />
        <div className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-cyan-300/70" style={{ left: `${lowPercent}%`, width: `${Math.max(0, highPercent - lowPercent)}%` }} />
        <input
          type="range"
          aria-label={`${label} minimum`}
          aria-valuetext={`${low} K`}
          min={min}
          max={max}
          step={step}
          value={low}
          onPointerDown={onStart}
          onPointerUp={onCommit}
          onPointerCancel={onCommit}
          onBlur={onCommit}
          onKeyDown={(event) => handleKey(event, true)}
          onKeyUp={(event) => handleKey(event, false)}
          onChange={(event) => onChange([Math.max(min, Math.min(Number(event.currentTarget.value), high - minGap)), high])}
          className={inputClassName}
        />
        <input
          type="range"
          aria-label={`${label} maximum`}
          aria-valuetext={`${high} K`}
          min={min}
          max={max}
          step={step}
          value={high}
          onPointerDown={onStart}
          onPointerUp={onCommit}
          onPointerCancel={onCommit}
          onBlur={onCommit}
          onKeyDown={(event) => handleKey(event, true)}
          onKeyUp={(event) => handleKey(event, false)}
          onChange={(event) => onChange([low, Math.min(max, Math.max(Number(event.currentTarget.value), low + minGap))])}
          className={inputClassName}
        />
      </div>
    </div>
  );
}

function EntityNameField({
  value,
  fallback,
  onCommit,
}: {
  readonly value?: string;
  readonly fallback: string;
  readonly onCommit: (name: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const commit = () => {
    const trimmed = draft.trim();
    const current = value?.trim() ?? "";
    if (trimmed === current) return;
    onCommit(trimmed || undefined);
  };
  return (
    <label className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      Name
      <Input
        value={draft}
        maxLength={120}
        placeholder={fallback}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        className="h-8 text-xs normal-case"
      />
    </label>
  );
}

function LightInspector({ engine, light, selection }: { readonly engine: SceneEngine; readonly light: SceneLight; readonly selection: LightSelection }) {
  const [draft, setDraft] = useState(light);
  const previewToken = useRef<PreviewToken | null>(null);
  const beginPreview = () => {
    if (previewToken.current) return;
    const layer = engine.getCommittedSnapshot().scene.layers.find((candidate) => candidate.id === selection.layerId);
    const current = layer?.type === "fog" ? layer.lightSources[selection.lightIndex] : undefined;
    if (current) previewToken.current = engine.beginPreview({ type: "light.update", ...selection, light: current });
  };
  const update = (next: SceneLight) => {
    beginPreview();
    setDraft(next);
    if (previewToken.current) engine.updatePreview(previewToken.current, { type: "light.update", ...selection, light: next });
  };
  const commit = () => {
    if (!previewToken.current) return;
    engine.commitPreview(previewToken.current);
    previewToken.current = null;
  };
  useEffect(() => () => {
    if (previewToken.current) engine.cancelPreview(previewToken.current);
  }, [engine]);
  const hsl = rgbToHsl(draft.color);
  const updateHsl = (next: Partial<typeof hsl>) => {
    update({ ...draft, color: { ...draft.color, ...hslToRgb({ ...hsl, ...next }) } });
  };
  return (
    <div className="space-y-3 p-2.5">
      <EntityNameField
        key={`${light.id ?? ""}:${light.name ?? ""}`}
        value={light.name}
        fallback={`Light ${selection.lightIndex + 1}`}
        onCommit={(name) => {
          beginPreview();
          update({ ...draft, name });
          queueMicrotask(commit);
        }}
      />
      <LightRadiusControl light={draft} color={rgbHex(draft.color)} onStart={beginPreview} onCommit={commit} onChange={(brightLightDistance, dimLightDistance) => update({ ...draft, brightLightDistance, dimLightDistance })} />
      <fieldset className="space-y-2 border border-violet-300/12 bg-black/15 p-2">
        <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Color · {rgbHex(draft.color).toUpperCase()}</legend>
        <ColorSlider label="Hue" value={hsl.h} min={0} max={360} background="linear-gradient(to right,#f43f5e,#f59e0b,#eab308,#22c55e,#06b6d4,#3b82f6,#8b5cf6,#ec4899,#f43f5e)" onStart={beginPreview} onCommit={commit} onChange={(h) => updateHsl({ h })} />
        <ColorSlider label="Saturation" value={hsl.s} min={0} max={100} background={`linear-gradient(to right,hsl(${hsl.h} 0% ${hsl.l}%),hsl(${hsl.h} 100% ${hsl.l}%))`} onStart={beginPreview} onCommit={commit} onChange={(s) => updateHsl({ s })} />
        <ColorSlider label="Lightness" value={hsl.l} min={0} max={100} background={`linear-gradient(to right,#000,hsl(${hsl.h} ${hsl.s}% 50%),#fff)`} onStart={beginPreview} onCommit={commit} onChange={(l) => updateHsl({ l })} />
        <ColorSlider label="Energy" value={draft.color.a / 255 * 100} min={0} max={100} background={`linear-gradient(to right,#000,${rgbHex(draft.color)})`} onStart={beginPreview} onCommit={commit} onChange={(a) => update({ ...draft, color: { ...draft.color, a: Math.round(a / 100 * 255) } })} />
      </fieldset>
      <div className="grid grid-cols-3 gap-1">
        {LIGHT_PRESETS.map((preset) => <Button key={preset.name} type="button" variant="outline" onClick={() => { beginPreview(); update({ ...draft, ...preset.light }); queueMicrotask(commit); }} className="h-8 px-1 text-[9px]">{preset.name}</Button>)}
      </div>
      <Button type="button" variant="destructive" onClick={() => engine.dispatch({ type: "light.remove", layerId: selection.layerId, lightIndex: selection.lightIndex })} className="h-8 w-full text-[10px]"><Trash2 /> Delete light</Button>
    </div>
  );
}

function LightRadiusControl({ color, light, onChange, onCommit, onStart }: {
  readonly color: string;
  readonly light: SceneLight;
  readonly onChange: (bright: number, dim: number) => void;
  readonly onCommit: () => void;
  readonly onStart: () => void;
}) {
  const maximum = 24;
  const bright = Math.min(maximum, light.brightLightDistance);
  const dim = Math.min(maximum, light.dimLightDistance);
  const rangeClass = "pointer-events-none absolute inset-0 h-8 w-full appearance-none bg-transparent [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-white/80 [&::-webkit-slider-thumb]:bg-[#100d20] [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,0.8)]";
  return (
    <fieldset className="space-y-1">
      <legend className="font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Light radius</legend>
      <div className="flex justify-between font-mono text-[9px] text-violet-100/50"><span>Bright {formatFeet(light.brightLightDistance)} ft</span><span>Dim {formatFeet(light.dimLightDistance)} ft</span></div>
      <div className="relative h-8">
        <div className="absolute top-3 right-0 left-0 h-2 border border-white/10" style={{ background: `linear-gradient(to right, ${color} 0%, ${color} ${bright / maximum * 100}%, color-mix(in srgb, ${color} 45%, transparent) ${bright / maximum * 100}%, transparent ${dim / maximum * 100}%)` }} />
        <input aria-label="Bright light radius" type="range" min="0" max={maximum} step="0.1" value={bright} onPointerDown={onStart} onPointerUp={onCommit} onKeyDown={onStart} onKeyUp={onCommit} onChange={(event) => onChange(Math.min(Number(event.currentTarget.value), light.dimLightDistance), light.dimLightDistance)} className={`${rangeClass} z-20`} />
        <input aria-label="Dim light radius" type="range" min="0" max={maximum} step="0.1" value={dim} onPointerDown={onStart} onPointerUp={onCommit} onKeyDown={onStart} onKeyUp={onCommit} onChange={(event) => onChange(light.brightLightDistance, Math.max(Number(event.currentTarget.value), light.brightLightDistance))} className={`${rangeClass} z-10`} />
      </div>
    </fieldset>
  );
}

function ColorSlider({ background, label, max, min, onChange, onCommit, onStart, value }: {
  readonly background: string;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly onChange: (value: number) => void;
  readonly onCommit: () => void;
  readonly onStart: () => void;
  readonly value: number;
}) {
  return <label className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">{label}<input type="range" min={min} max={max} step="1" value={value} onPointerDown={onStart} onPointerUp={onCommit} onPointerCancel={onCommit} onBlur={onCommit} onKeyDown={(event) => { if (isRangeChangeKey(event.key)) onStart(); }} onKeyUp={(event) => { if (isRangeChangeKey(event.key)) onCommit(); }} onChange={(event) => onChange(Number(event.currentTarget.value))} className="h-3 w-full cursor-ew-resize appearance-none border border-white/10 [&::-webkit-slider-runnable-track]:h-2 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:mt-[-3px] [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-[#100d20]" style={{ background }} /></label>;
}

function isRangeChangeKey(key: string): boolean {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End" || key === "PageUp" || key === "PageDown";
}

function FogPolygonInspector({
  engine,
  selection,
  polygon,
}: {
  readonly engine: SceneEngine;
  readonly selection: NonNullable<SceneEngineSnapshot["selectedFogPolygon"]>;
  readonly polygon: Extract<SceneEngineSnapshot["scene"]["layers"][number], { readonly type: "fog" }>["fogPolygons"][number];
}) {
  return (
    <div className="p-2.5">
      <EntityNameField
        key={`${selection.layerId}:${selection.collection}:${selection.polygonIndex}:${polygon.name ?? ""}`}
        value={polygon.name}
        fallback={selection.collection === "fog" ? `Fog polygon ${selection.polygonIndex + 1}` : selection.collection === "clear" ? `Clear polygon ${selection.polygonIndex + 1}` : `Wall ${selection.polygonIndex + 1}`}
        onCommit={(name) => {
          engine.dispatch({ type: "fog.polygon.update", ...selection, polygon: { ...polygon, name } });
        }}
      />
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2.5">
        <Metric label="Type" value={selection.collection === "fog" ? "Conceal" : selection.collection === "clear" ? "Clear" : "Light wall"} />
        <Metric label="Vertices" value={String(polygon.vertices.length)} />
        <Metric label="Table" value={polygon.visibleOnTable ? "Visible" : "Editor only"} />
      </div>
      <Separator className="my-2 bg-violet-300/10" />
      <p className="text-[10px] leading-5 text-violet-100/60">Drag a vertex ring to reshape this {selection.collection === "wall" ? "wall" : "polygon"}, or drag {selection.collection === "wall" ? "its line" : "inside it"} to move the whole shape. Click its outline or layer entry to select it.</p>
      <Separator className="my-2 bg-violet-300/10" />
      <div className="grid gap-1.5">
        <Button
          variant="outline"
          onClick={() => engine.dispatch({ type: "fog.polygon.update", ...selection, polygon: { ...polygon, visibleOnTable: !polygon.visibleOnTable } })}
          className="h-8 text-[10px]"
        >
          {polygon.visibleOnTable ? <EyeOff /> : <Eye />}
          {polygon.visibleOnTable ? "Hide on player table" : "Show on player table"}
        </Button>
        <Button
          variant="destructive"
          onClick={() => engine.dispatch({ type: "fog.polygon.remove", ...selection })}
          className="h-8 text-[10px]"
        >
          <Trash2 /> Delete {selection.collection === "wall" ? "wall" : "polygon"}
        </Button>
      </div>
    </div>
  );
}

function SceneInspector({ engine, sceneSnapshot }: { readonly engine: SceneEngine; readonly sceneSnapshot: SceneEngineSnapshot }) {
  return (
    <div className="p-2.5">
      <p className="text-[10px] leading-4 text-violet-100/60">
        Select an image, video, light, wall, or fog polygon on the canvas or in the layer stack to inspect and edit it.
      </p>
      <p className="mt-2 text-[10px] leading-4 text-violet-100/45">
        Use the display view tool to position the player table and edit scene environment settings.
      </p>
      <RenameDialog
        subject="scene"
        currentName={sceneSnapshot.scene.name}
        onRename={(name) => engine.dispatch({ type: "scene.rename", name })}
        trigger={<Button variant="outline" className="mt-3 h-8 w-full text-[10px]"><Pencil aria-hidden="true" /> Rename scene</Button>}
      />
    </div>
  );
}

function SceneEnvironmentInspector({ engine, environment }: {
  readonly engine: SceneEngine;
  readonly environment: SceneEnvironment;
}) {
  return (
    <div className="space-y-3 p-2.5">
      <p className="text-[10px] leading-4 text-violet-100/60">
        Grid and ambient light are saved with the scene and follow it to the player table, exports, and previews.
      </p>
      <SceneEnvironmentControls engine={engine} environment={environment} />
    </div>
  );
}

function SceneEnvironmentControls({ engine, environment }: {
  readonly engine: SceneEngine;
  readonly environment: SceneEnvironment;
}) {
  const previewToken = useRef<PreviewToken | null>(null);
  const beginPreview = () => {
    if (previewToken.current) return;
    const current = engine.getCommittedSnapshot().scene.environment;
    previewToken.current = engine.beginPreview({ type: "scene.environment.update", environment: current });
  };
  const update = (next: SceneEnvironment) => {
    beginPreview();
    if (previewToken.current) {
      engine.updatePreview(previewToken.current, { type: "scene.environment.update", environment: next });
    }
  };
  const commit = () => {
    if (!previewToken.current) return;
    engine.commitPreview(previewToken.current);
    previewToken.current = null;
  };
  useEffect(() => () => {
    if (previewToken.current) engine.cancelPreview(previewToken.current);
  }, [engine]);
  return (
    <>
      <fieldset className="space-y-2 border border-violet-300/12 bg-black/15 p-2">
        <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Grid</legend>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">Line color</span>
          <Button
            type="button"
            variant="outline"
            aria-pressed={environment.grid.color === null}
            onClick={() => {
              update({
                ...environment,
                grid: { ...environment.grid, color: environment.grid.color === null ? { r: 255, g: 255, b: 255 } : null },
              });
              queueMicrotask(commit);
            }}
            className="h-6 px-2 text-[9px]"
          >
            {environment.grid.color === null ? "Auto contrast" : "Custom color"}
          </Button>
        </div>
        {environment.grid.color ? (
          <RgbColorField
            label="Grid color"
            value={environment.grid.color}
            onChange={(color) => update({ ...environment, grid: { ...environment.grid, color } })}
            onCommit={commit}
          />
        ) : (
          <p className="text-[9px] leading-4 text-violet-100/45">Grid lines invert map colors for contrast.</p>
        )}
        <EffectSlider
          label="Opacity"
          value={environment.grid.opacity * 100}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(environment.grid.opacity * 100)}%`}
          onStart={beginPreview}
          onCommit={commit}
          onChange={(value) => update({ ...environment, grid: { ...environment.grid, opacity: value / 100 } })}
        />
      </fieldset>
      <fieldset className="space-y-2 border border-violet-300/12 bg-black/15 p-2">
        <legend className="px-1 font-mono text-[9px] tracking-[0.12em] text-violet-100/55 uppercase">Ambient light</legend>
        <EffectSlider
          label="Intensity"
          value={environment.ambient.intensity * 100}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(environment.ambient.intensity * 100)}%`}
          onStart={beginPreview}
          onCommit={commit}
          onChange={(value) => update({ ...environment, ambient: { ...environment.ambient, intensity: value / 100 } })}
        />
        <RgbColorField
          label="Ambient color"
          value={environment.ambient.color}
          onChange={(color) => update({ ...environment, ambient: { ...environment.ambient, color } })}
          onCommit={commit}
        />
        <p className="text-[9px] leading-4 text-violet-100/45">Sets unlit baseline brightness when a fog layer contains lights. 6% matches the default.</p>
      </fieldset>
    </>
  );
}

function RgbColorField({ label, value, onChange, onCommit }: {
  readonly label: string;
  readonly value: RgbColor;
  readonly onChange: (color: RgbColor) => void;
  readonly onCommit: () => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span>{label}</span>
      <span className="flex items-center gap-1.5">
        <span className="text-violet-100/65">{rgbHex(value).toUpperCase()}</span>
        <input
          type="color"
          aria-label={label}
          value={rgbHex(value)}
          onChange={(event) => onChange(hexToRgb(event.currentTarget.value))}
          onBlur={onCommit}
          className="size-6 cursor-pointer border border-violet-300/20 bg-transparent p-0"
        />
      </span>
    </label>
  );
}

function RenameDialog({ subject, currentName, onRename, trigger }: {
  readonly subject: "scene" | "layer";
  readonly currentName: string;
  readonly onRename: (name: string) => ReturnType<SceneEngine["dispatch"]>;
  readonly trigger: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => {
      setOpen(next);
      if (next) {
        setDraft(currentName);
        setError(null);
      }
    }}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={(event) => {
          event.preventDefault();
          const result = onRename(draft);
          if (!result.ok) setError(result.error);
          else setOpen(false);
        }}>
          <DialogHeader>
            <DialogTitle>Rename {subject}</DialogTitle>
            <DialogDescription>Names may be up to 120 characters.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-2">
            <Label htmlFor={`rename-${subject}`} className="font-mono text-[9px] tracking-[0.16em] text-violet-200/55 uppercase">Name</Label>
            <Input id={`rename-${subject}`} autoFocus value={draft} maxLength={120} onChange={(event) => setDraft(event.target.value)} />
          </div>
          {error ? <p role="alert" className="mt-2 text-xs text-red-300">{error}</p> : null}
          <DialogFooter className="mt-5">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={!draft.trim()}>Save name</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const LIGHT_PRESETS = [
  { name: "Torch", light: { brightLightDistance: 4, dimLightDistance: 8, color: { r: 255, g: 255, b: 255, a: 255 } } },
  { name: "Lantern", light: { brightLightDistance: 6, dimLightDistance: 12, color: { r: 255, g: 255, b: 255, a: 255 } } },
  { name: "Flame", light: { brightLightDistance: 2, dimLightDistance: 4, color: { r: 255, g: 167, b: 117, a: 255 } } },
  { name: "Dancing", light: { brightLightDistance: 0, dimLightDistance: 2, color: { r: 190, g: 190, b: 255, a: 255 } } },
  { name: "Daylight", light: { brightLightDistance: 12, dimLightDistance: 24, color: { r: 200, g: 240, b: 255, a: 255 } } },
] as const;

function rgbHex(color: { readonly r: number; readonly g: number; readonly b: number }): string {
  return `#${[color.r, color.g, color.b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgb(hex: string): RgbColor {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "ffffff";
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

function formatFeet(gridDistance: number): string {
  return String(Number((gridDistance * 5).toFixed(1)));
}

function rgbToHsl(color: { readonly r: number; readonly g: number; readonly b: number }): { readonly h: number; readonly s: number; readonly l: number } {
  const [r, g, b] = [color.r, color.g, color.b].map((value) => value / 255);
  const maximum = Math.max(r, g, b);
  const minimum = Math.min(r, g, b);
  const delta = maximum - minimum;
  const l = (maximum + minimum) / 2;
  const h = delta === 0 ? 0 : maximum === r ? 60 * (((g - b) / delta) % 6) : maximum === g ? 60 * ((b - r) / delta + 2) : 60 * ((r - g) / delta + 4);
  return {
    h: Math.round(h < 0 ? h + 360 : h),
    s: Math.round(delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1)) * 100),
    l: Math.round(l * 100),
  };
}

function hslToRgb({ h, l, s }: { readonly h: number; readonly s: number; readonly l: number }) {
  const saturation = s / 100;
  const lightness = l / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = h / 60;
  const x = chroma * (1 - Math.abs(section % 2 - 1));
  const [r, g, b] = section < 1 ? [chroma, x, 0] : section < 2 ? [x, chroma, 0] : section < 3 ? [0, chroma, x] : section < 4 ? [0, x, chroma] : section < 5 ? [x, 0, chroma] : [chroma, 0, x];
  const match = lightness - chroma / 2;
  return { r: Math.round((r + match) * 255), g: Math.round((g + match) * 255), b: Math.round((b + match) * 255) };
}
