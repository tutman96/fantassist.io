"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";

import {
  beginCloudLogin,
  beginCloudRegistration,
  deleteCloudCampaign,
  fetchCloudAsset,
  fetchCloudManifest,
  fetchCloudScene,
  fetchCloudSession,
  finishCloudLogin,
  finishCloudRegistration,
  listCloudCampaigns,
  logoutCloud,
  putCloudManifest,
  putCloudScene,
} from "@/cloud/client/api";
import { uploadCloudAsset } from "@/cloud/client/asset-upload";
import {
  deleteCampaignFromCloud,
  pullCampaignFromCloud,
  pullSceneFromCloud,
  syncCampaignToCloud,
  type CloudCampaignTransport,
  type PullCampaignResult,
  type PullSceneResult,
} from "@/cloud/client/campaign-sync";
import { createCloudSyncStateStore, type CampaignCloudSyncEntry, type CampaignCloudSyncState } from "@/cloud/client/sync-state";
import { summarizeCloudManifest, type CloudCampaignManifest, type CloudCampaignSummary, type CloudUser } from "@/cloud/contracts";
import { useEditorScene } from "@/features/scenes/editor-scene-context";

interface CloudSyncContextValue {
  readonly session: CloudUser | null;
  readonly sessionChecked: boolean;
  readonly cloudConfigured: boolean;
  readonly configurationMessage: string | null;
  readonly cloudCampaigns: readonly CloudCampaignSummary[];
  readonly cloudListLoading: boolean;
  readonly cloudListLoaded: boolean;
  readonly cloudListError: string | null;
  readonly syncState: CampaignCloudSyncState;
  readonly syncing: Readonly<Record<string, boolean>>;
  readonly syncErrors: Readonly<Record<string, string | null>>;
  register(): Promise<void>;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  refreshCloudCampaigns(): Promise<void>;
  toggleCampaignSync(campaignId: string): Promise<void>;
  syncCampaign(campaignId: string): Promise<void>;
  pullCampaign(campaignId: string): Promise<PullCampaignResult>;
  pullScene(campaignId: string, sceneKey: string): Promise<PullSceneResult>;
}

const CloudSyncContext = createContext<CloudSyncContextValue | null>(null);

export function CloudSyncProvider({ children }: { readonly children: React.ReactNode }) {
  const editorScene = useEditorScene();
  const [session, setSession] = useState<CloudUser | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [cloudConfigured, setCloudConfigured] = useState(false);
  const [configurationMessage, setConfigurationMessage] = useState<string | null>(null);
  const [cloudCampaigns, setCloudCampaigns] = useState<readonly CloudCampaignSummary[]>([]);
  const [cloudListLoading, setCloudListLoading] = useState(false);
  const [cloudListLoaded, setCloudListLoaded] = useState(false);
  const [cloudListError, setCloudListError] = useState<string | null>(null);
  const [syncStateStore] = useState(createCloudSyncStateStore);
  const [syncState, setSyncState] = useState<CampaignCloudSyncState>({});
  const [syncStateLoaded, setSyncStateLoaded] = useState(false);
  const [syncing, setSyncing] = useState<Readonly<Record<string, boolean>>>({});
  const [syncErrors, setSyncErrors] = useState<Readonly<Record<string, string | null>>>({});

  const syncStateRef = useRef<CampaignCloudSyncState>({});
  const sessionRef = useRef<CloudUser | null>(null);
  const latest = useRef({ editorScene, session });
  const syncingRef = useRef(new Set<string>());
  const rerunRef = useRef(new Set<string>());
  const syncPromisesRef = useRef(new Map<string, Promise<void>>());
  const lastAutoSyncKey = useRef<string | null>(null);

  useEffect(() => {
    latest.current = { editorScene, session };
    sessionRef.current = session;
  }, [editorScene, session]);

  const updateSyncState = useCallback(async (
    updater: (current: CampaignCloudSyncState) => CampaignCloudSyncState
  ) => {
    const next = updater(syncStateRef.current);
    if (next === syncStateRef.current) return;
    syncStateRef.current = next;
    setSyncState(next);
    await syncStateStore.save(next);
  }, [syncStateStore]);

  const refreshCloudCampaigns = useCallback(async () => {
    setCloudListLoading(true);
    setCloudListLoaded(false);
    setCloudListError(null);
    try {
      const campaigns = await listCloudCampaigns();
      setCloudCampaigns(campaigns);
      setCloudListLoaded(true);
    } catch (cause) {
      const message = errorMessage(cause, "Unable to load cloud campaigns");
      setCloudListError(message);
      setCloudListLoaded(true);
      throw new Error(message);
    } finally {
      setCloudListLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void syncStateStore.load().then((state) => {
      if (cancelled) return;
      syncStateRef.current = state;
      setSyncState(state);
      setSyncStateLoaded(true);
    }).catch(() => {
      if (!cancelled) setSyncStateLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [syncStateStore]);

  useEffect(() => {
    let cancelled = false;
    void fetchCloudSession().then((response) => {
      if (cancelled) return;
      setCloudConfigured(response.cloudConfigured);
      setConfigurationMessage(response.message ?? null);
      setSession(response.user);
      setSessionChecked(true);
      if (response.user) {
        void refreshCloudCampaigns().catch(() => undefined);
      }
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setConfigurationMessage(errorMessage(cause, "Unable to reach cloud sync"));
      setSessionChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshCloudCampaigns]);

  const queueCampaignSync = useCallback((campaignId: string) => {
    const currentSession = sessionRef.current;
    if (!currentSession) return;
    if (syncingRef.current.has(campaignId)) {
      rerunRef.current.add(campaignId);
      return;
    }
    const context = latest.current.editorScene;
    if (!context?.campaigns.some((campaign) => campaign.id === campaignId)) return;
    if (!(syncStateRef.current[campaignId]?.enabled ?? false)) return;
    syncingRef.current.add(campaignId);
    setSyncing((current) => ({ ...current, [campaignId]: true }));
    setSyncErrors((current) => ({ ...current, [campaignId]: null }));

    const task = (async () => {
      let keepGoing = true;
      while (keepGoing) {
        rerunRef.current.delete(campaignId);
        const state = latest.current;
        const user = state.session;
        const campaign = state.editorScene?.campaigns.find((candidate) => candidate.id === campaignId);
        if (!user || !campaign || !state.editorScene || !(syncStateRef.current[campaignId]?.enabled ?? false)) break;
        try {
          const transport = createCloudTransport(user.id);
          const entry = syncStateRef.current[campaignId];
          const result = await syncCampaignToCloud({
            repositories: state.editorScene.repositories,
            campaign,
            transport,
            knownSceneKeys: entry?.syncedSceneKeys,
            knownAssetIds: entry?.syncedAssetIds,
          });
          const manifest = result.manifest;
          if (result.pulledRemoteChanges) {
            const context = latest.current.editorScene;
            await context?.reloadCatalog();
            await context?.refreshActiveScene();
          }
          const summary = summarizeCloudManifest(manifest);
          setCloudCampaigns((current) => [
            summary,
            ...current.filter((candidate) => candidate.id !== campaignId),
          ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
          await updateSyncState((current) => {
            const currentEntry = current[campaignId];
            if (!currentEntry?.enabled) return current;
            return {
              ...current,
              [campaignId]: {
                ...currentEntry,
                lastSyncedAt: manifest.updatedAt,
                ...syncBaselineFromManifest(manifest),
              },
            };
          });
        } catch (cause) {
          setSyncErrors((current) => ({
            ...current,
            [campaignId]: errorMessage(cause, "Unable to sync campaign"),
          }));
        }
        keepGoing = rerunRef.current.has(campaignId)
          && (syncStateRef.current[campaignId]?.enabled ?? false)
          && Boolean(latest.current.session);
      }
      syncingRef.current.delete(campaignId);
      setSyncing((current) => {
        if (!current[campaignId]) return current;
        const next = { ...current };
        delete next[campaignId];
        return next;
      });
    })();
    syncPromisesRef.current.set(campaignId, task);
    void task.finally(() => {
      if (syncPromisesRef.current.get(campaignId) === task) syncPromisesRef.current.delete(campaignId);
    });
  }, [updateSyncState]);

  useEffect(() => {
    if (!editorScene?.catalogReady || !syncStateLoaded || !session) return;
    const autoKey = `${session.id}:${editorScene.mutationSeq}:${syncStateLoaded}`;
    if (lastAutoSyncKey.current === autoKey) return;
    lastAutoSyncKey.current = autoKey;
    const campaignIds = new Set(editorScene.campaigns.map((campaign) => campaign.id));
    for (const [campaignId, entry] of Object.entries(syncStateRef.current)) {
      if (entry.enabled && campaignIds.has(campaignId)) queueCampaignSync(campaignId);
    }
  }, [editorScene?.catalogReady, editorScene?.mutationSeq, editorScene?.campaigns, session, syncStateLoaded, queueCampaignSync]);

  const activeSceneKeyForPoll = editorScene?.activeSceneKey ?? "";
  const activeCampaignForPoll = editorScene?.activeCampaignId
    ?? activeSceneKeyForPoll.split("/", 1)[0]
    ?? null;
  const activePollSceneKey = activeCampaignForPoll
    && activeSceneKeyForPoll.startsWith(`${activeCampaignForPoll}/`)
    ? activeSceneKeyForPoll
    : "";
  const pollActiveCampaign = Boolean(
    session
    && syncStateLoaded
    && editorScene?.catalogReady
    && activeCampaignForPoll
    && syncState[activeCampaignForPoll]?.enabled
  );

  useEffect(() => {
    if (!pollActiveCampaign || !session?.id || !activeCampaignForPoll) return;
    const campaignId = activeCampaignForPoll;
    const sceneKey = activePollSceneKey;
    let stopped = false;
    let inFlight = false;

    const poll = async () => {
      if (stopped || inFlight) return;
      const context = latest.current.editorScene;
      const user = latest.current.session;
      if (!context || !user || (sceneKey && context.status === "saving")) return;
      if (syncingRef.current.has(campaignId)) return;
      inFlight = true;
      try {
        const transport = createCloudTransport(user.id);
        const manifest = await fetchCloudManifest(campaignId);
        if (stopped || !manifest) return;
        const localScenes = await context.repositories.listScenes(campaignId);
        const localVersions = new Map(localScenes.map((record) => [record.key, record.scene.version]));
        const entry = syncStateRef.current[campaignId];
        const lastSyncedAt = entry?.lastSyncedAt ?? "";
        const remoteAdvancedSinceSync = manifest.updatedAt > lastSyncedAt;
        const baselineSceneKeys = entry?.syncedSceneKeys ? new Set(entry.syncedSceneKeys) : null;
        const manifestSceneKeys = new Set(manifest.scenes.map((scene) => scene.key));
        const hasRemoteDeletion = baselineSceneKeys
          ? [...baselineSceneKeys].some((key) => !manifestSceneKeys.has(key) && localVersions.has(key))
          : false;
        const hasRemoteChanges = hasRemoteDeletion || manifest.scenes.some((scene) => {
          const localVersion = localVersions.get(scene.key);
          if (localVersion === undefined) {
            if (baselineSceneKeys?.has(scene.key)) return false;
            return baselineSceneKeys ? true : remoteAdvancedSinceSync;
          }
          return scene.version > localVersion;
        });
        if (!hasRemoteChanges) return;
        await pullCampaignFromCloud({
          repositories: context.repositories,
          campaignId,
          transport,
          activeSceneKey: sceneKey || null,
          ...(entry?.syncedSceneKeys ? { knownSceneKeys: entry.syncedSceneKeys } : {}),
        });
        if (sceneKey) {
          await pullSceneFromCloud({
            repositories: context.repositories,
            campaignId,
            sceneKey,
            transport,
          });
        }
        if (stopped) return;
        await context.reloadCatalog();
        if (sceneKey) await context.refreshActiveScene();
        const summary = summarizeCloudManifest(manifest);
        setCloudCampaigns((current) => [
          summary,
          ...current.filter((candidate) => candidate.id !== summary.id),
        ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
        setSyncErrors((current) => {
          if (!(campaignId in current) || current[campaignId] === null) return current;
          return { ...current, [campaignId]: null };
        });
        await updateSyncState((current) => {
          const currentEntry = current[campaignId];
          if (!currentEntry?.enabled) return current;
          return {
            ...current,
            [campaignId]: {
              ...currentEntry,
              lastSyncedAt: manifest.updatedAt,
              ...syncBaselineFromManifest(manifest),
            },
          };
        });
      } catch {
        // Cloud polling is best effort; the next tick retries.
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const interval = window.setInterval(() => void poll(), 4000);
    return () => {
      stopped = true;
      window.clearInterval(interval);
    };
  }, [pollActiveCampaign, session?.id, activeCampaignForPoll, activePollSceneKey, updateSyncState]);

  useEffect(() => {
    if (!editorScene?.catalogReady || !syncStateLoaded || !session) return;
    const existingIds = new Set(editorScene.campaigns.map((campaign) => campaign.id));
    for (const [campaignId, entry] of Object.entries(syncStateRef.current)) {
      if (!entry.enabled || existingIds.has(campaignId) || syncingRef.current.has(campaignId)) continue;
      void (async () => {
        try {
          await deleteCloudCampaign(campaignId);
        } catch {
          // Removing a locally deleted campaign from the cloud is best effort.
        }
        await updateSyncState((current) => {
          if (!current[campaignId]) return current;
          const next = { ...current };
          delete next[campaignId];
          return next;
        });
        setCloudCampaigns((current) => current.filter((campaign) => campaign.id !== campaignId));
      })();
    }
  }, [editorScene?.catalogReady, editorScene?.campaigns, session, syncStateLoaded, updateSyncState]);

  const applySignedInUser = async (user: CloudUser) => {
    sessionRef.current = user;
    latest.current = { ...latest.current, session: user };
    setSession(user);
    setConfigurationMessage(null);
    await refreshCloudCampaigns().catch(() => undefined);
  };

  const register = async () => {
    if (!browserSupportsWebAuthn()) throw new Error("This browser does not support passkeys");
    const options = await beginCloudRegistration();
    let response;
    try {
      response = await startRegistration({ optionsJSON: options });
    } catch (cause) {
      throw new Error(passkeyErrorMessage(cause));
    }
    const user = await finishCloudRegistration(response);
    await applySignedInUser(user);
  };

  const signIn = async () => {
    if (!browserSupportsWebAuthn()) throw new Error("This browser does not support passkeys");
    const options = await beginCloudLogin();
    let response;
    try {
      response = await startAuthentication({ optionsJSON: options });
    } catch (cause) {
      throw new Error(passkeyErrorMessage(cause));
    }
    const user = await finishCloudLogin(response);
    await applySignedInUser(user);
  };

  const signOut = async () => {
    await logoutCloud();
    setSession(null);
    setCloudCampaigns([]);
    setCloudListLoaded(true);
    setCloudListError(null);
    lastAutoSyncKey.current = null;
  };

  const toggleCampaignSync = async (campaignId: string) => {
    const user = sessionRef.current;
    if (!user) throw new Error("Sign in with a passkey to manage cloud sync");
    const campaign = latest.current.editorScene?.campaigns.find((candidate) => candidate.id === campaignId);
    if (!campaign) throw new Error("Campaign no longer exists");
    const enabled = syncStateRef.current[campaignId]?.enabled ?? false;
    if (!enabled) {
      const context = latest.current.editorScene;
      if (!context) throw new Error("Fantassist storage is not ready");
      const transport = createCloudTransport(user.id);
      const manifest = await transport.fetchManifest(campaignId);
      if (manifest) {
        const localKeys = new Set((await context.repositories.listScenes(campaignId)).map((record) => record.key));
        const hasCloudOnlyScenes = manifest.scenes.some((scene) => !localKeys.has(scene.key));
        if (hasCloudOnlyScenes) {
          await pullCampaignFromCloud({
            repositories: context.repositories,
            campaignId,
            transport,
            activeSceneKey: context.activeSceneKey || null,
          });
          await context.reloadCatalog();
        }
      }
      const baseline: Pick<CampaignCloudSyncEntry, "syncedSceneKeys" | "syncedAssetIds"> = manifest
        ? syncBaselineFromManifest(manifest)
        : { syncedSceneKeys: [], syncedAssetIds: [] };
      await updateSyncState((current) => ({
        ...current,
        [campaignId]: {
          enabled: true,
          lastSyncedAt: current[campaignId]?.lastSyncedAt,
          ...baseline,
        },
      }));
      queueCampaignSync(campaignId);
      return;
    }
    const previous = syncStateRef.current[campaignId];
    await updateSyncState((current) => ({
      ...current,
      [campaignId]: { ...current[campaignId]!, enabled: false },
    }));
    try {
      const pending = syncPromisesRef.current.get(campaignId);
      if (pending) await pending.catch(() => undefined);
      await deleteCampaignFromCloud(createCloudTransport(user.id), campaignId);
      await updateSyncState((current) => {
        if (!current[campaignId]) return current;
        const next = { ...current };
        delete next[campaignId];
        return next;
      });
      setSyncErrors((current) => {
        if (!(campaignId in current)) return current;
        const next = { ...current };
        delete next[campaignId];
        return next;
      });
      setCloudCampaigns((current) => current.filter((candidate) => candidate.id !== campaignId));
    } catch (cause) {
      if (previous) {
        await updateSyncState((current) => ({ ...current, [campaignId]: previous }));
      }
      throw new Error(errorMessage(cause, "Unable to remove the cloud copy"));
    }
  };

  const syncCampaign = async (campaignId: string) => {
    queueCampaignSync(campaignId);
    const pending = syncPromisesRef.current.get(campaignId);
    if (pending) await pending.catch(() => undefined);
  };

  const pullCampaign = async (campaignId: string) => {
    const user = sessionRef.current;
    if (!user) throw new Error("Sign in with a passkey to restore cloud campaigns");
    const context = latest.current.editorScene;
    if (!context) throw new Error("Fantassist storage is not ready");
    const result = await pullCampaignFromCloud({
      repositories: context.repositories,
      campaignId,
      transport: createCloudTransport(user.id),
      activeSceneKey: context.activeSceneKey || null,
    });
    await context.reloadCatalog();
    await updateSyncState((current) => ({
      ...current,
      [campaignId]: {
        enabled: true,
        lastSyncedAt: result.updatedAt,
        syncedSceneKeys: result.sceneKeys,
        syncedAssetIds: result.assetIds,
      },
    }));
    return result;
  };

  const pullScene = async (campaignId: string, sceneKey: string) => {
    const user = sessionRef.current;
    if (!user) throw new Error("Sign in with a passkey to download cloud scenes");
    const context = latest.current.editorScene;
    if (!context) throw new Error("Fantassist storage is not ready");
    const result = await pullSceneFromCloud({
      repositories: context.repositories,
      campaignId,
      sceneKey,
      transport: createCloudTransport(user.id),
    });
    await context.reloadCatalog();
    return result;
  };

  return (
    <CloudSyncContext value={{
      session,
      sessionChecked,
      cloudConfigured,
      configurationMessage,
      cloudCampaigns,
      cloudListLoading,
      cloudListLoaded,
      cloudListError,
      syncState,
      syncing,
      syncErrors,
      register,
      signIn,
      signOut,
      refreshCloudCampaigns,
      toggleCampaignSync,
      syncCampaign,
      pullCampaign,
      pullScene,
    }}>
      {children}
    </CloudSyncContext>
  );
}

export function useCloudSync(): CloudSyncContextValue {
  const context = useContext(CloudSyncContext);
  if (!context) throw new Error("useCloudSync must be used inside CloudSyncProvider");
  return context;
}

function createCloudTransport(userId: string): CloudCampaignTransport {
  return {
    fetchManifest: fetchCloudManifest,
    putScene: putCloudScene,
    putManifest: async (campaignId, manifest, options) => {
      await putCloudManifest(campaignId, manifest, options?.expectedUpdatedAt);
    },
    deleteCampaign: deleteCloudCampaign,
    uploadAsset: (campaignId, assetId, file) => uploadCloudAsset({ userId, campaignId, assetId, file }),
    fetchScene: fetchCloudScene,
    fetchAsset: fetchCloudAsset,
  };
}

function syncBaselineFromManifest(
  manifest: CloudCampaignManifest
): Pick<CampaignCloudSyncEntry, "syncedSceneKeys" | "syncedAssetIds"> {
  return {
    syncedSceneKeys: manifest.scenes.map((scene) => scene.key),
    syncedAssetIds: manifest.assets.map((asset) => asset.id),
  };
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function passkeyErrorMessage(cause: unknown): string {
  if (cause instanceof DOMException) {
    if (cause.name === "NotAllowedError" || cause.name === "AbortError") {
      return "The passkey prompt was cancelled or timed out.";
    }
    if (cause.name === "InvalidStateError") {
      return "A passkey is already registered on this device.";
    }
    if (cause.name === "SecurityError") {
      return "Passkeys require HTTPS or localhost.";
    }
  }
  return errorMessage(cause, "Passkey request failed");
}
