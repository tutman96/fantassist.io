"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";

import { createSceneEngine } from "@/engine/scene-engine";
import type { SceneEngine } from "@/engine/scene-engine";
import type { GridPoint } from "@/engine/table-camera";
import { useSharedTableSession } from "@/features/table/table-session-context";
import { createV1Repositories } from "@/persistence/v1/repositories";
import type { V1Repositories } from "@/persistence/v1/repositories";
import { applyAssetVisibilityMetadata, hydrateAssetDisplayNames, patchV1SceneTransforms, projectV1Scene } from "@/persistence/v1/scene-adapter";
import { campaignExportFilename, prepareV1CampaignExport, sceneExportFilename } from "@/persistence/v1/campaign-export";
import { createBlankV1SceneRecord, prepareV1SceneExport, prepareV1SceneImport } from "@/persistence/v1/scene-lifecycle";
import { decodeV1Scene, encodeV1Scene } from "@/persistence/v1/scene-codec";
import { SceneConflictError } from "@/persistence/v1/types";
import type { V1Campaign, V1SceneRecord } from "@/persistence/v1/types";
import type { ImageAsset } from "@/engine/scene-document";
import { createBrowserMediaLoader } from "@/renderer/browser-image-loader";
import type { MediaAssetLoader } from "@/renderer/image-texture";
import { downloadBlob } from "./download-blob";

export interface SceneCatalogItem {
  readonly key: string;
  readonly campaignId: string;
  readonly name: string;
  readonly version: number;
  readonly prototype: boolean;
}

export interface CampaignAssetItem {
  readonly id: string;
  readonly name: string;
  readonly type: "image" | "video";
  readonly intrinsicSize: { readonly width: number; readonly height: number };
}

interface AssetClipboardItem {
  readonly mediaId: string;
  readonly name: string;
  readonly type: "image" | "video";
  readonly intrinsicSize: { readonly width: number; readonly height: number };
  readonly transform: ImageAsset["transform"];
  readonly calibration?: ImageAsset["calibration"];
  readonly volume?: number;
}

export type ScenePersistenceStatus = "loading" | "prototype" | "saved" | "saving" | "conflict" | "error";

interface EditorSceneContextValue {
  readonly engine: SceneEngine;
  readonly mediaLoader: MediaAssetLoader;
  readonly repositories: V1Repositories;
  readonly campaigns: readonly V1Campaign[];
  readonly scenes: readonly SceneCatalogItem[];
  readonly catalogReady: boolean;
  readonly mutationSeq: number;
  readonly activeCampaignId: string | null;
  readonly activeSceneKey: string;
  readonly displayedSceneKey: string;
  readonly status: ScenePersistenceStatus;
  readonly error: string | null;
  getAssetFile(assetId: string): Promise<File | null>;
  reloadCatalog(): Promise<void>;
  refreshActiveScene(): Promise<"unchanged" | "reloaded" | "conflict">;
  selectCampaign(id: string): Promise<void>;
  createCampaign(name: string): Promise<string>;
  renameCampaign(id: string, name: string): Promise<void>;
  deleteCampaign(id: string): Promise<string | null>;
  createScene(name: string): Promise<string>;
  duplicateScene(key: string): Promise<string>;
  renameScene(key: string, name: string): Promise<void>;
  deleteScene(key: string): Promise<void>;
  importScene(file: File): Promise<string>;
  exportScene(key: string): Promise<void>;
  exportCampaign(id: string): Promise<void>;
  displayScene(): Promise<void>;
  selectScene(key: string): Promise<void>;
  createAssetLayer(): void;
  createFogLayer(): void;
  createEffectsLayer(): string;
  uploadAssets(files: readonly File[], placement: { readonly centerGrid: GridPoint; readonly heightGrid: number; readonly layerId: string }): Promise<void>;
  replaceAssetMedia(assetId: string, file: File): Promise<void>;
  duplicateAsset(assetId: string): Promise<void>;
  copyAsset(assetId: string): void;
  pasteAsset(): Promise<void>;
  clipboardAsset: AssetClipboardItem | null;
  listCampaignAssets(): Promise<readonly CampaignAssetItem[]>;
  insertCampaignAsset(assetId: string, placement: { readonly centerGrid: GridPoint; readonly heightGrid: number; readonly layerId: string }): Promise<void>;
}

const EditorSceneContext = createContext<EditorSceneContextValue | null>(null);

export function EditorSceneProvider({ children }: { readonly children: React.ReactNode }) {
  const tableSession = useSharedTableSession();
  const [engine] = useState(createSceneEngine);
  const [repositories] = useState<V1Repositories>(createV1Repositories);
  const [mediaLoader] = useState(() => createBrowserMediaLoader((id) => repositories.getAsset(id), { audible: false }));
  const [getAssetFile] = useState(() => (id: string) => repositories.getAsset(id));
  const [campaigns, setCampaigns] = useState<readonly V1Campaign[]>([]);
  const [scenes, setScenes] = useState<readonly SceneCatalogItem[]>([]);
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(null);
  const [activeSceneKey, setActiveSceneKey] = useState("");
  const [displayedSceneKey, setDisplayedSceneKey] = useState("");
  const [catalogReady, setCatalogReady] = useState(false);
  const [mutationSeq, setMutationSeq] = useState(0);
  const [status, setStatus] = useState<ScenePersistenceStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [clipboardAsset, setClipboardAsset] = useState<AssetClipboardItem | null>(null);
  const activeRecord = useRef<V1SceneRecord | null>(null);
  const savedEngineRevision = useRef(0);
  const queuedSaveRevision = useRef(0);
  const generation = useRef(0);
  const saveQueue = useRef(Promise.resolve());
  const unsubscribeExternal = useRef<() => void>(() => undefined);
  const hydrating = useRef(false);

  const clearActiveScene = () => {
    generation.current++;
    unsubscribeExternal.current();
    activeRecord.current = null;
    savedEngineRevision.current = 0;
    queuedSaveRevision.current = 0;
    setActiveSceneKey("");
    setStatus("prototype");
    setError(null);
  };

  const hydrate = async (record: V1SceneRecord, options?: { readonly fitTable?: boolean }) => {
    const projected = projectV1Scene(record.scene);
    const [namedDocument, metadata] = await Promise.all([
      hydrateAssetDisplayNames(projected, (id) => repositories.getAsset(id)),
      repositories.getSceneMetadata(record.key),
    ]);
    const document = applyAssetVisibilityMetadata(namedDocument, metadata?.assetVisibility);
    hydrating.current = true;
    activeRecord.current = record;
    savedEngineRevision.current = document.version;
    queuedSaveRevision.current = document.version;
    engine.replaceCommittedScene(document, document.version);
    if (tableSession && options?.fitTable !== false) tableSession.fitTable(document.table);
    hydrating.current = false;
  };

  const refreshActiveScene = async (): Promise<"unchanged" | "reloaded" | "conflict"> => {
    await saveQueue.current;
    const current = activeRecord.current;
    if (!current) return "unchanged";
    const ownGeneration = generation.current;
    const latest = await repositories.loadScene(current.key);
    if (!latest) {
      if (generation.current !== ownGeneration) return "unchanged";
      const deletedKey = current.key;
      clearActiveScene();
      setScenes((currentScenes) => currentScenes.filter((scene) => scene.key !== deletedKey));
      if (displayedSceneKey === deletedKey) {
        await repositories.putSetting("displayed_scene", null);
        setDisplayedSceneKey("");
      }
      setError("This scene was deleted from the cloud.");
      return "reloaded";
    }
    if (latest.scene.version <= current.scene.version) return "unchanged";
    if (generation.current !== ownGeneration) return "unchanged";
    if (engine.getSnapshot().revision > savedEngineRevision.current) {
      setStatus("conflict");
      setError("This scene changed in the cloud. Reload it before continuing.");
      return "conflict";
    }
    const tableChanged = JSON.stringify(current.scene.table ?? null) !== JSON.stringify(latest.scene.table ?? null);
    await hydrate(latest, { fitTable: tableChanged });
    setStatus("saved");
    setError(null);
    return "reloaded";
  };

  const markMutated = () => setMutationSeq((current) => current + 1);

  const reloadCatalog = async () => {
    const [campaignValues, sceneRecords] = await Promise.all([
      repositories.listCampaigns(),
      repositories.listScenes(),
    ]);
    setCampaigns(campaignValues);
    setScenes(sceneRecords.map(catalogItem));
    setActiveCampaignId((current) => current && campaignValues.some((campaign) => campaign.id === current)
      ? current
      : campaignValues[0]?.id ?? null);
  };

  const watchExternalChanges = (key: string, ownGeneration: number) => {
    unsubscribeExternal.current();
    unsubscribeExternal.current = repositories.subscribeScene(key, () => {
      void repositories.loadScene(key).then(async (latest) => {
        if (!latest || generation.current !== ownGeneration) return;
        const current = activeRecord.current;
        if (!current || latest.scene.version === current.scene.version) return;
        if (engine.getSnapshot().revision > savedEngineRevision.current) {
          setStatus("conflict");
          setError("This scene changed in another Fantassist tab. Reload it before continuing.");
          return;
        }
        await hydrate(latest);
        setStatus("saved");
      }).catch((cause: unknown) => {
        setStatus("error");
        setError(cause instanceof Error ? cause.message : "Unable to reload the changed scene");
      });
    });
  };

  const selectScene = async (key: string) => {
    await saveQueue.current;
    const ownGeneration = ++generation.current;
    setStatus("loading");
    setError(null);
    try {
      const record = await repositories.loadScene(key);
      if (!record || generation.current !== ownGeneration) return;
      await hydrate(record);
      setActiveCampaignId(record.campaignId);
      setActiveSceneKey(key);
      setStatus("saved");
      await repositories.putSetting("last_campaign", record.campaignId);
      watchExternalChanges(key, ownGeneration);
    } catch (cause) {
      setStatus("error");
      setError(cause instanceof Error ? cause.message : "Unable to open the scene");
    }
  };
  const selectCampaign = async (id: string) => {
    if (!campaigns.some((campaign) => campaign.id === id)) throw new Error("Campaign no longer exists");
    setActiveCampaignId(id);
    await repositories.putSetting("last_campaign", id);
  };
  const displayScene = async () => {
    const key = activeRecord.current?.key;
    if (!key) throw new Error("Open a persisted scene before displaying it");
    await repositories.putSetting("displayed_scene", key);
    setDisplayedSceneKey(key);
  };
  const createCampaign = async (name: string) => {
    const trimmed = validName(name, "Campaign");
    const campaign = { id: crypto.randomUUID(), name: trimmed };
    await repositories.putCampaign(campaign);
    setCampaigns((current) => [...current, campaign].sort((a, b) => a.name.localeCompare(b.name)));
    setActiveCampaignId(campaign.id);
    clearActiveScene();
    await repositories.putSetting("last_campaign", campaign.id);
    markMutated();
    return campaign.id;
  };
  const renameCampaign = async (id: string, name: string) => {
    const campaign = campaigns.find((candidate) => candidate.id === id);
    if (!campaign) throw new Error("Campaign no longer exists");
    const trimmed = validName(name, "Campaign");
    if (campaign.name === trimmed) return;
    const renamed = { ...campaign, name: trimmed };
    await repositories.putCampaign(renamed);
    setCampaigns((current) => current.map((candidate) => candidate.id === id ? renamed : candidate)
      .sort((a, b) => a.name.localeCompare(b.name)));
    markMutated();
  };
  const activateCreatedScene = async (record: V1SceneRecord) => {
    setScenes((current) => [...current.filter((scene) => scene.key !== record.key), catalogItem(record)]
      .sort((a, b) => a.name.localeCompare(b.name)));
    await selectScene(record.key);
  };
  const createScene = async (name: string) => {
    if (!activeCampaignId) throw new Error("Choose a campaign before creating a scene");
    const trimmed = validName(name, "Scene");
    const record = createBlankV1SceneRecord(activeCampaignId, trimmed);
    await repositories.createScene(record);
    markMutated();
    await activateCreatedScene(record);
    return record.key;
  };
  const duplicateScene = async (key: string) => {
    await saveQueue.current;
    const record = await repositories.loadScene(key);
    if (!record) throw new Error("Scene no longer exists");
    const existing = await repositories.listScenes(record.campaignId);
    const name = uniqueSceneName(`${record.scene.name} Copy`, existing.map((candidate) => candidate.scene.name));
    const newKey = `${record.campaignId}/${crypto.randomUUID()}`;
    const clone = decodeV1Scene(encodeV1Scene(record.scene));
    const scene = { ...clone, id: newKey, name, version: 0 };
    const metadata = await repositories.getSceneMetadata(key);
    const duplicate: V1SceneRecord = { key: newKey, campaignId: record.campaignId, scene };
    await repositories.createScene(duplicate);
    if (metadata) await repositories.putSceneMetadata(newKey, metadata);
    markMutated();
    await activateCreatedScene(duplicate);
    return newKey;
  };

  const renameScene = async (key: string, name: string) => {
    const trimmed = validName(name, "Scene");
    if (key === activeSceneKey && activeRecord.current?.key === key) {
      const result = engine.dispatch({ type: "scene.rename", name: trimmed });
      if (!result.ok) throw new Error(result.error);
      setScenes((current) => current.map((scene) => scene.key === key ? { ...scene, name: trimmed } : scene)
        .sort((a, b) => a.name.localeCompare(b.name)));
      return;
    }
    await saveQueue.current;
    const record = await repositories.loadScene(key);
    if (!record) throw new Error("Scene no longer exists");
    if (record.scene.name === trimmed) return;
    const saved = await repositories.saveScene({
      ...record,
      scene: { ...record.scene, name: trimmed, version: record.scene.version + 1 },
    }, record.scene.version);
    setScenes((current) => current.map((scene) => scene.key === key ? catalogItem(saved) : scene)
      .sort((a, b) => a.name.localeCompare(b.name)));
    markMutated();
  };

  const deleteScene = async (key: string) => {
    await saveQueue.current;
    const record = await repositories.loadScene(key);
    if (!record) return;
    const remaining = (await repositories.listScenes()).filter((candidate) => candidate.key !== key);
    if (activeRecord.current?.key === key) clearActiveScene();
    await repositories.deleteScene(key);
    await removeUnreferencedAssets([record], remaining, repositories);
    setScenes((current) => current.filter((scene) => scene.key !== key));
    if (displayedSceneKey === key) {
      await repositories.putSetting("displayed_scene", null);
      setDisplayedSceneKey("");
    }
    markMutated();
  };

  const deleteCampaign = async (id: string) => {
    await saveQueue.current;
    if (!campaigns.some((campaign) => campaign.id === id)) return activeCampaignId;
    const removed = await repositories.listScenes(id);
    const remaining = (await repositories.listScenes()).filter((record) => record.campaignId !== id);
    if (activeRecord.current?.campaignId === id) clearActiveScene();
    for (const record of removed) await repositories.deleteScene(record.key);
    await removeUnreferencedAssets(removed, remaining, repositories);
    await repositories.deleteCampaign(id);
    const nextCampaigns = campaigns.filter((campaign) => campaign.id !== id);
    const fallback = activeCampaignId !== id && nextCampaigns.some((campaign) => campaign.id === activeCampaignId)
      ? activeCampaignId
      : [...nextCampaigns].sort((a, b) => a.name.localeCompare(b.name))[0]?.id ?? null;
    setCampaigns(nextCampaigns);
    setScenes((current) => current.filter((scene) => scene.campaignId !== id));
    setActiveCampaignId(fallback);
    await repositories.putSetting("last_campaign", fallback);
    if (removed.some((record) => record.key === displayedSceneKey)) {
      await repositories.putSetting("displayed_scene", null);
      setDisplayedSceneKey("");
    }
    markMutated();
    return fallback;
  };

  const exportScene = async (key: string) => {
    await saveQueue.current;
    const record = await repositories.loadScene(key);
    if (!record) throw new Error("Scene no longer exists");
    const bytes = await prepareV1SceneExport(record, (id) => repositories.getAsset(id));
    downloadBlob(new Blob([Uint8Array.from(bytes)], { type: "application/octet-stream" }), sceneExportFilename(record.scene.name));
  };

  const exportCampaign = async (id: string) => {
    await saveQueue.current;
    const campaign = campaigns.find((candidate) => candidate.id === id);
    if (!campaign) throw new Error("Campaign no longer exists");
    const blob = await prepareV1CampaignExport(await repositories.listScenes(id), (assetId) => repositories.getAsset(assetId));
    downloadBlob(blob, campaignExportFilename(campaign));
  };
  const importScene = async (file: File) => {
    if (!activeCampaignId) throw new Error("Choose a campaign before importing a scene");
    const records = await repositories.listScenes(activeCampaignId);
    const prepared = prepareV1SceneImport(new Uint8Array(await file.arrayBuffer()), activeCampaignId, records);
    const storedIds: string[] = [];
    try {
      for (const item of prepared.files) {
        await repositories.putAsset(item.id, item.file);
        storedIds.push(item.id);
      }
      await repositories.createScene(prepared.record);
    } catch (cause) {
      await Promise.all(storedIds.map((id) => repositories.removeAsset(id)));
      throw cause;
    }
    markMutated();
    await activateCreatedScene(prepared.record);
    return prepared.record.key;
  };
  const uploadAssets = async (
    files: readonly File[],
    placement: { readonly centerGrid: GridPoint; readonly heightGrid: number; readonly layerId: string }
  ) => {
    if (status === "conflict") throw new Error("Resolve the scene conflict before uploading media");
    const existingRecord = activeRecord.current;
    if (!existingRecord) throw new Error("Create a scene before uploading media");
    const campaignId = existingRecord.campaignId;
    const layerId = placement.layerId;
    if (!layerId) throw new Error("This scene does not have an asset layer");
    if (existingRecord && !engine.getSnapshot().scene.layers.some((layer) => layer.id === layerId && layer.type === "assets")) {
      throw new Error(`Unknown asset layer '${layerId}'`);
    }
    const prepared = [];
    for (const [index, file] of files.entries()) {
      const kind = file.type.startsWith("image/") ? "image" as const : file.type.startsWith("video/") ? "video" as const : null;
      if (!kind) throw new Error(`Unsupported media type '${file.type || "unknown"}'. Choose an image or video file.`);
      const dimensions = kind === "image" ? await readImageDimensions(file) : await readVideoDimensions(file);
      const id = `${campaignId}/${crypto.randomUUID()}`;
      const height = Math.max(0.25, placement.heightGrid);
      const width = height * dimensions.width / dimensions.height;
      prepared.push({
        file,
        asset: {
          id,
          layerId,
          mediaId: id,
          name: file.name.replace(/\.[^.]+$/, "") || `Uploaded ${kind}`,
          type: kind,
          visible: true,
          intrinsicSize: dimensions,
          ...(kind === "video" ? { volume: 1 } : {}),
          transform: {
            x: placement.centerGrid.x - width / 2 + index,
            y: placement.centerGrid.y - height / 2 + index,
            rotation: 0,
            width,
            height,
          },
        },
      });
    }

    const layer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === layerId);
    if (!layer) throw new Error("This scene does not have an asset layer");
    for (const { file, asset } of prepared) {
      await repositories.putAsset(asset.id, file);
      const result = engine.dispatch({
        type: "asset.insert",
        asset,
      });
      if (!result.ok) {
        await repositories.removeAsset(asset.id);
        throw new Error(result.error);
      }
    }
  };
  const replaceAssetMedia = async (assetId: string, file: File) => {
    if (status === "conflict") throw new Error("Resolve the scene conflict before replacing media");
    const existingRecord = activeRecord.current;
    if (!existingRecord) throw new Error("Create a scene before replacing media");
    const asset = engine.getSnapshot().scene.assets.find((candidate) => candidate.id === assetId);
    if (!asset) throw new Error("Select an asset to replace its media");
    const kind = file.type.startsWith("image/") ? "image" as const : file.type.startsWith("video/") ? "video" as const : null;
    if (!kind) throw new Error(`Unsupported media type '${file.type || "unknown"}'. Choose an image or video file.`);
    if (kind !== asset.type) {
      throw new Error(`Choose a ${asset.type} file to replace this ${asset.type} asset`);
    }
    const dimensions = kind === "image" ? await readImageDimensions(file) : await readVideoDimensions(file);
    const id = `${existingRecord.campaignId}/${crypto.randomUUID()}`;
    await repositories.putAsset(id, file);
    const replacement: ImageAsset = {
      ...asset,
      id,
      mediaId: id,
      name: asset.name,
      intrinsicSize: dimensions,
    };
    const result = engine.dispatch({ type: "asset.replace", assetId, asset: replacement });
    if (!result.ok) {
      await repositories.removeAsset(id);
      throw new Error(result.error);
    }
  };

  const duplicateAsset = async (assetId: string) => {
    if (status === "conflict") throw new Error("Resolve the scene conflict before duplicating assets");
    const existingRecord = activeRecord.current;
    if (!existingRecord) throw new Error("Create a scene before duplicating assets");
    const asset = engine.getSnapshot().scene.assets.find((candidate) => candidate.id === assetId);
    if (!asset) throw new Error("Select an asset to duplicate");
    const file = await repositories.getAsset(asset.mediaId);
    if (!file) throw new Error("The asset file is missing from browser storage");
    const id = `${existingRecord.campaignId}/${crypto.randomUUID()}`;
    await repositories.putAsset(id, file);
    const duplicate: ImageAsset = {
      ...asset,
      id,
      mediaId: id,
      name: `${asset.name} Copy`,
      transform: {
        ...asset.transform,
        x: asset.transform.x + 1,
        y: asset.transform.y + 1,
      },
    };
    const result = engine.dispatch({ type: "asset.insert", asset: duplicate });
    if (!result.ok) {
      await repositories.removeAsset(id);
      throw new Error(result.error);
    }
  };

  const copyAsset = (assetId: string) => {
    const asset = engine.getSnapshot().scene.assets.find((candidate) => candidate.id === assetId);
    if (!asset) return;
    setClipboardAsset({
      mediaId: asset.mediaId,
      name: asset.name,
      type: asset.type,
      intrinsicSize: { ...asset.intrinsicSize },
      transform: { ...asset.transform },
      ...(asset.calibration ? { calibration: { ...asset.calibration } } : {}),
      ...(asset.volume !== undefined ? { volume: asset.volume } : {}),
    });
  };

  const assetLayerForInsert = (): { readonly id: string } | null => {
    const snapshot = engine.getSnapshot();
    const selectedAsset = snapshot.selectedAssetId
      ? snapshot.scene.assets.find((asset) => asset.id === snapshot.selectedAssetId)
      : undefined;
    if (selectedAsset) return { id: selectedAsset.layerId };
    const selectedLayer = snapshot.scene.layers.find((layer) => layer.id === snapshot.selectedLayerId && layer.type === "assets");
    if (selectedLayer) return { id: selectedLayer.id };
    const topAssetLayer = [...snapshot.scene.layers].reverse().find((layer) => layer.type === "assets");
    return topAssetLayer ? { id: topAssetLayer.id } : null;
  };

  const pasteAsset = async () => {
    if (!clipboardAsset) throw new Error("Copy an asset before pasting");
    if (status === "conflict") throw new Error("Resolve the scene conflict before pasting assets");
    const existingRecord = activeRecord.current;
    if (!existingRecord) throw new Error("Create a scene before pasting assets");
    const layer = assetLayerForInsert();
    if (!layer) throw new Error("Add an asset layer before pasting assets");
    const file = await repositories.getAsset(clipboardAsset.mediaId);
    if (!file) throw new Error("The copied asset file is missing from browser storage");
    const id = `${existingRecord.campaignId}/${crypto.randomUUID()}`;
    await repositories.putAsset(id, file);
    const pasted: ImageAsset = {
      id,
      layerId: layer.id,
      mediaId: id,
      name: `${clipboardAsset.name} Copy`,
      type: clipboardAsset.type,
      visible: true,
      intrinsicSize: { ...clipboardAsset.intrinsicSize },
      transform: {
        ...clipboardAsset.transform,
        x: clipboardAsset.transform.x + 1,
        y: clipboardAsset.transform.y + 1,
      },
      ...(clipboardAsset.calibration ? { calibration: { ...clipboardAsset.calibration } } : {}),
      ...(clipboardAsset.type === "video" && clipboardAsset.volume !== undefined ? { volume: clipboardAsset.volume } : {}),
    };
    const result = engine.dispatch({ type: "asset.insert", asset: pasted });
    if (!result.ok) {
      await repositories.removeAsset(id);
      throw new Error(result.error);
    }
  };

  const listCampaignAssets = async (): Promise<readonly CampaignAssetItem[]> => {
    const campaignId = activeCampaignId;
    if (!campaignId) return [];
    const records = await repositories.listScenes(campaignId);
    const items = new Map<string, CampaignAssetItem>();
    for (const record of records) {
      for (const layer of record.scene.layers) {
        for (const asset of Object.values(layer.assetLayer?.assets ?? {})) {
          if ((asset.type !== 0 && asset.type !== 1) || !asset.size || items.has(asset.id)) continue;
          const file = await repositories.getAsset(asset.id);
          const fallbackName = asset.id.split("/").at(-1) ?? "Asset";
          items.set(asset.id, {
            id: asset.id,
            name: file?.name.replace(/\.[^.]+$/, "") || fallbackName,
            type: asset.type === 1 ? "video" : "image",
            intrinsicSize: { ...asset.size },
          });
        }
      }
    }
    return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
  };

  const insertCampaignAsset = async (
    assetId: string,
    placement: { readonly centerGrid: GridPoint; readonly heightGrid: number; readonly layerId: string }
  ) => {
    if (status === "conflict") throw new Error("Resolve the scene conflict before adding assets");
    const existingRecord = activeRecord.current;
    if (!existingRecord) throw new Error("Create a scene before adding assets");
    if (engine.getSnapshot().scene.assets.some((asset) => asset.id === assetId)) {
      throw new Error("This asset is already in the current scene");
    }
    const layer = engine.getSnapshot().scene.layers.find((candidate) => candidate.id === placement.layerId && candidate.type === "assets");
    if (!layer) throw new Error("This scene does not have that asset layer");
    const items = await listCampaignAssets();
    const item = items.find((candidate) => candidate.id === assetId);
    if (!item) throw new Error("This campaign asset is no longer available");
    const file = await repositories.getAsset(assetId);
    if (!file) throw new Error("This campaign asset file is missing from browser storage");
    const height = Math.max(0.25, placement.heightGrid);
    const width = height * item.intrinsicSize.width / item.intrinsicSize.height;
    const asset: ImageAsset = {
      id: item.id,
      layerId: layer.id,
      mediaId: item.id,
      name: item.name,
      type: item.type,
      visible: true,
      intrinsicSize: { ...item.intrinsicSize },
      ...(item.type === "video" ? { volume: 1 } : {}),
      transform: {
        x: placement.centerGrid.x - width / 2,
        y: placement.centerGrid.y - height / 2,
        rotation: 0,
        width,
        height,
      },
    };
    const result = engine.dispatch({ type: "asset.insert", asset });
    if (!result.ok) throw new Error(result.error);
  };

  const createAssetLayer = () => {
    if (!activeRecord.current) throw new Error("Add an asset to create a persisted scene first");
    if (status === "conflict") throw new Error("Resolve the scene conflict before adding a layer");
    const count = engine.getSnapshot().scene.layers.filter((layer) => layer.type === "assets").length;
    const id = crypto.randomUUID();
    const result = engine.dispatch({
      type: "layer.insert",
      layer: {
        id,
        name: `Assets ${count + 1}`,
        type: "assets",
        visible: true,
        assetIds: [],
      },
    });
    if (!result.ok) throw new Error(result.error);
    engine.dispatch({ type: "layer.select", layerId: id });
  };
  const createFogLayer = () => {
    if (!activeRecord.current) throw new Error("Create a persisted scene before adding a fog layer");
    if (status === "conflict") throw new Error("Resolve the scene conflict before adding a layer");
    const count = engine.getSnapshot().scene.layers.filter((layer) => layer.type === "fog").length;
    const id = crypto.randomUUID();
    const result = engine.dispatch({
      type: "layer.insert",
      layer: {
        id,
        name: `Fog ${count + 1}`,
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
  };
  const createEffectsLayer = () => {
    if (!activeRecord.current) throw new Error("Create a persisted scene before adding an effects layer");
    if (status === "conflict") throw new Error("Resolve the scene conflict before adding a layer");
    const count = engine.getSnapshot().scene.layers.filter((layer) => layer.type === "effects").length;
    const id = crypto.randomUUID();
    const result = engine.dispatch({
      type: "layer.insert",
      layer: { id, name: `Effects ${count + 1}`, type: "effects", visible: true, effects: [] },
    });
    if (!result.ok) throw new Error(result.error);
    engine.dispatch({ type: "layer.select", layerId: id });
    return id;
  };
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      repositories.listCampaigns(),
      repositories.listScenes(),
      repositories.getSetting<string>("displayed_scene"),
      repositories.getSetting<string>("last_campaign"),
      repositories.getSetting<{ width: number; height: number }>("table_resolution"),
      repositories.getSetting<number>("table_size"),
    ]).then(async ([campaignValues, sceneRecords, displayedScene, lastCampaign, resolution, diagonal]) => {
      if (cancelled) return;
      setCampaigns(campaignValues);
      if (resolution && tableSession) tableSession.updateConfiguration({ display: { resolutionPx: resolution } });
      if (diagonal && tableSession) tableSession.updateConfiguration({ display: { diagonalInches: diagonal } });
      if (campaignValues.length === 0) {
        setStatus("prototype");
        setCatalogReady(true);
        return;
      }
      const catalog = sceneRecords.map(catalogItem);
      setScenes(catalog);
      setDisplayedSceneKey(sceneRecords.some((record) => record.key === displayedScene) ? displayedScene! : "");
      const campaignId = campaignValues.some((campaign) => campaign.id === lastCampaign)
        ? lastCampaign!
        : sceneRecords.find((record) => record.key === displayedScene)?.campaignId ?? campaignValues[0].id;
      setActiveCampaignId(campaignId);
      setStatus("prototype");
      setCatalogReady(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setStatus("error");
      setError(cause instanceof Error ? cause.message : "Unable to read Fantassist storage");
    });
    return () => {
      cancelled = true;
      unsubscribeExternal.current();
    };
  }, [repositories, tableSession]);

  useEffect(() => engine.subscribe(() => {
    if (hydrating.current || status === "conflict") return;
    const record = activeRecord.current;
    const committed = engine.getCommittedSnapshot();
    if (!record || committed.revision <= Math.max(savedEngineRevision.current, queuedSaveRevision.current)) return;
    const ownGeneration = generation.current;
    queuedSaveRevision.current = committed.revision;
    setStatus("saving");
    saveQueue.current = saveQueue.current.then(async () => {
      if (generation.current !== ownGeneration) return;
      const currentRecord = activeRecord.current;
      if (!currentRecord) return;
      const nextVersion = currentRecord.scene.version + 1;
      const nextScene = patchV1SceneTransforms(currentRecord.scene, committed.scene, nextVersion);
      const saved = await repositories.saveScene(
        { ...currentRecord, scene: nextScene },
        currentRecord.scene.version
      );
      await repositories.putSceneMetadata(saved.key, {
        assetVisibility: Object.fromEntries(committed.scene.assets.map((asset) => [asset.id, asset.visible])),
      });
      activeRecord.current = saved;
      savedEngineRevision.current = Math.max(savedEngineRevision.current, committed.revision);
      setScenes((current) => current.map((scene) => scene.key === saved.key
        ? { ...scene, name: saved.scene.name, version: saved.scene.version }
        : scene));
      setMutationSeq((current) => current + 1);
      if (engine.getSnapshot().revision === committed.revision && queuedSaveRevision.current === committed.revision) setStatus("saved");
    }).catch((cause: unknown) => {
      if (cause instanceof SceneConflictError) {
        setStatus("conflict");
      } else {
        setStatus("error");
      }
      setError(cause instanceof Error ? cause.message : "Unable to save the scene");
    });
  }), [engine, repositories, status]);

  return (
    <EditorSceneContext value={{
      engine,
      mediaLoader,
      repositories,
      campaigns,
      scenes,
      catalogReady,
      mutationSeq,
      activeCampaignId,
      activeSceneKey,
      displayedSceneKey,
      status,
      error,
      getAssetFile,
      reloadCatalog,
      refreshActiveScene,
      selectCampaign,
      createCampaign,
      renameCampaign,
      deleteCampaign,
      createScene,
      duplicateScene,
      renameScene,
      deleteScene,
      importScene,
      exportScene,
      exportCampaign,
      displayScene,
      selectScene,
      createAssetLayer,
      createFogLayer,
      createEffectsLayer,
      uploadAssets,
      replaceAssetMedia,
      duplicateAsset,
      copyAsset,
      pasteAsset,
      clipboardAsset,
      listCampaignAssets,
      insertCampaignAsset,
    }}>
      {children}
    </EditorSceneContext>
  );
}

function validName(name: string, subject: "Campaign" | "Scene"): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(`${subject} name is required`);
  if (trimmed.length > 120) throw new Error(`${subject} name must be 120 characters or fewer`);
  return trimmed;
}

function assetIds(records: readonly V1SceneRecord[]): Set<string> {
  return new Set(records.flatMap((record) => record.scene.layers.flatMap((layer) => Object.keys(layer.assetLayer?.assets ?? {}))));
}

async function removeUnreferencedAssets(
  removed: readonly V1SceneRecord[],
  remaining: readonly V1SceneRecord[],
  repositories: V1Repositories
): Promise<void> {
  const retained = assetIds(remaining);
  await Promise.all([...assetIds(removed)].filter((id) => !retained.has(id)).map((id) => repositories.removeAsset(id)));
}

function uniqueSceneName(base: string, existing: readonly string[]): string {
  const names = new Set(existing);
  if (!names.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} ${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
}

function catalogItem(record: V1SceneRecord): SceneCatalogItem {
  return { key: record.key, campaignId: record.campaignId, name: record.scene.name, version: record.scene.version, prototype: false };
}

export function useEditorScene(): EditorSceneContextValue | null {
  return useContext(EditorSceneContext);
}

async function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 1 || bitmap.height < 1) throw new Error(`Image '${file.name}' has invalid dimensions`);
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

async function readVideoDimensions(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  video.playsInline = true;
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => finish(new Error(`Timed out reading video '${file.name}'`)), 15_000);
      const cleanup = () => {
        window.clearTimeout(timeout);
        video.removeEventListener("loadedmetadata", handleLoaded);
        video.removeEventListener("error", handleError);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const handleLoaded = () => finish();
      const handleError = () => finish(new Error(`Video '${file.name}' could not be decoded`));
      video.addEventListener("loadedmetadata", handleLoaded);
      video.addEventListener("error", handleError);
      video.src = url;
      video.load();
    });
    if (video.videoWidth < 1 || video.videoHeight < 1) {
      throw new Error(`Video '${file.name}' has invalid dimensions`);
    }
    return { width: video.videoWidth, height: video.videoHeight };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
