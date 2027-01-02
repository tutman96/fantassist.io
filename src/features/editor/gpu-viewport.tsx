"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { createSceneEngine } from "@/engine/scene-engine";
import type { SceneEngine } from "@/engine/scene-engine";
import { createTableSession } from "@/engine/table-session";
import type { SceneContextMenuRequest } from "@/features/editor/scene-context-menu";
import { SceneContextMenu } from "@/features/editor/scene-context-menu";
import { EditorToolbar } from "@/features/editor/editor-toolbar";
import type { EditorTool, EffectTool } from "@/features/editor/editor-tool";
import { ensureEffectsLayer, ensureFogLayer } from "@/features/editor/editor-tool";
import { useEditorInteractions } from "@/features/editor/use-editor-interactions";
import { useSceneViewport } from "@/features/editor/use-scene-viewport";
import { CameraStatus, EditorGestureHints, RendererGate } from "@/features/editor/viewport-status";
import { WorkspacePanels } from "@/features/editor/workspace-panels";
import { synchronizeSceneEngine } from "@/features/presentation/scene-session-channel";
import { useEditorScene } from "@/features/scenes/editor-scene-context";
import { synchronizeTableSession } from "@/features/presentation/table-session-channel";
import { useSharedTableSession } from "@/features/table/table-session-context";
import { createV1Repositories } from "@/persistence/v1/repositories";
import { createBrowserMediaLoader } from "@/renderer/browser-image-loader";
import type { MediaAssetLoader } from "@/renderer/image-texture";
import type { RenderProfile } from "@/renderer/scene-renderer";
import { browserSceneShaders } from "@/renderer/vgpu/browser-shaders";

export function GpuViewport({ profile, engine: providedEngine, mediaLoader: providedMediaLoader }: {
  readonly profile: RenderProfile;
  readonly engine?: SceneEngine;
  readonly mediaLoader?: MediaAssetLoader;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sharedSession = useSharedTableSession();
  const editorScene = useEditorScene();
  const [ownedSession] = useState(createTableSession);
  const [tool, setTool] = useState<EditorTool>("assets");
  const [effectTool, setEffectTool] = useState<EffectTool>("rain");
  const [effectsLayerId, setEffectsLayerId] = useState<string | null>(null);
  const [sceneMenu, setSceneMenu] = useState<SceneContextMenuRequest | null>(null);
  const session = sharedSession ?? ownedSession;
  const [ownedEngine] = useState(createSceneEngine);
  const [ownedMediaLoader] = useState(() => {
    const repositories = createV1Repositories();
    return createBrowserMediaLoader((id) => repositories.getAsset(id), { audible: profile === "output" });
  });
  const engine = providedEngine ?? editorScene?.engine ?? ownedEngine;
  const tableSnapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const sceneSnapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const presentationEnabled = profile === "output" || !editorScene || editorScene.activeSceneKey === editorScene.displayedSceneKey;
  const asset = sceneSnapshot.scene.assets[0];

  useEffect(() => synchronizeTableSession(session, profile), [profile, session]);
  useEffect(() => presentationEnabled
    ? synchronizeSceneEngine(engine, profile)
    : undefined, [engine, presentationEnabled, profile]);

  const status = useSceneViewport({
    canvasRef,
    engine,
    mediaLoader: providedMediaLoader ?? editorScene?.mediaLoader ?? ownedMediaLoader,
    profile,
    sceneSnapshot,
    shaders: browserSceneShaders,
    session,
    tableSnapshot,
    tableEditing: tool === "table",
  });
  const closeSceneMenu = useCallback(() => setSceneMenu(null), []);
  const openSceneContextMenu = (request: SceneContextMenuRequest) => {
    if (request.target.kind === "canvas" && !editorScene?.clipboardAsset) return;
    setSceneMenu(request);
  };
  const { cursor, ...canvasEvents } = useEditorInteractions({
    assetRotation: asset?.transform.rotation ?? 0,
    canvasRef,
    engine,
    effectTool,
    onSceneContextMenu: openSceneContextMenu,
    onToolChange: setTool,
    profile,
    effectsLayerId,
    session,
    tool,
  });
  const selectEffect = (nextEffect: EffectTool, layerId: string) => {
    engine.cancelActivePreview();
    setEffectTool(nextEffect);
    setEffectsLayerId(layerId);
    setTool("effects");
  };
  const changeTool = (nextTool: EditorTool) => {
    if ((nextTool === "fog" || nextTool === "fog-clear" || nextTool === "wall" || nextTool === "light") && !sceneSnapshot.scene.layers.some((layer) => layer.type === "fog")) {
      ensureFogLayer(engine);
    }
    if (nextTool === "effects") setEffectsLayerId(ensureEffectsLayer(engine));
    setTool(nextTool);
  };

  return (
    <div className="relative size-full overflow-hidden bg-[#03050d]">
      <canvas
        ref={canvasRef}
        aria-label={profile === "editor" ? "Fantassist scene editor" : "Fantassist table output"}
        data-scene-id={sceneSnapshot.scene.id}
        data-scene-revision={sceneSnapshot.revision}
        data-preview-active={sceneSnapshot.previewActive}
        data-fog-polygons={sceneSnapshot.scene.layers.reduce((count, layer) => count + (layer.type === "fog" ? layer.fogPolygons.length : 0), 0)}
        data-fog-clear-polygons={sceneSnapshot.scene.layers.reduce((count, layer) => count + (layer.type === "fog" ? layer.fogClearPolygons.length : 0), 0)}
        data-asset-x={asset?.transform.x}
        data-asset-y={asset?.transform.y}
        data-asset-width={asset?.transform.width}
        data-asset-height={asset?.transform.height}
        data-asset-rotation={asset?.transform.rotation}
        data-table-origin-x={sceneSnapshot.scene.table.originGrid.x}
        data-table-origin-y={sceneSnapshot.scene.table.originGrid.y}
        data-table-scale={sceneSnapshot.scene.table.scale}
        className="block size-full touch-none"
        style={{ cursor }}
        {...canvasEvents}
      />

      {profile === "editor" ? (
        <>
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_18%_16%,rgba(59,130,246,0.07),transparent_28%),radial-gradient(circle_at_83%_74%,rgba(217,70,239,0.06),transparent_30%)]" />
          <EditorToolbar
            engine={engine}
            sceneSnapshot={sceneSnapshot}
            session={session}
            tableSnapshot={tableSnapshot}
            tool={tool}
            onToolChange={changeTool}
            effectTool={effectTool}
            onEffectToolChange={(nextEffect) => {
              selectEffect(nextEffect, ensureEffectsLayer(engine));
            }}
          />
          <WorkspacePanels
            engine={engine}
            sceneSnapshot={sceneSnapshot}
            tableSnapshot={tableSnapshot}
            tool={tool}
            onToolChange={changeTool}
          />
          {sceneMenu ? (
            <SceneContextMenu
              key={`${sceneMenu.x}:${sceneMenu.y}:${sceneMenu.target.kind}`}
              menu={sceneMenu}
              engine={engine}
              sceneSnapshot={sceneSnapshot}
              onClose={closeSceneMenu}
            />
          ) : null}
           <EditorGestureHints effectTool={effectTool} tool={tool} />
          {status === "ready" ? (
            <CameraStatus sceneSnapshot={sceneSnapshot} tableSnapshot={tableSnapshot} />
          ) : null}
        </>
      ) : null}

      <RendererGate status={status} />
    </div>
  );
}
