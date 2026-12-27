import localforage from "localforage";

export interface CampaignCloudSyncEntry {
  readonly enabled: boolean;
  readonly lastSyncedAt?: string;
}

export type CampaignCloudSyncState = Readonly<Record<string, CampaignCloudSyncEntry>>;

const SETTINGS_DATABASE = "settings";
const SYNC_STATE_KEY = "cloud_sync_campaigns";

export interface CloudSyncStateStore {
  load(): Promise<CampaignCloudSyncState>;
  save(state: CampaignCloudSyncState): Promise<void>;
}

export function createCloudSyncStateStore(name = SETTINGS_DATABASE): CloudSyncStateStore {
  return {
    async load() {
      const settings = localforage.createInstance({ name });
      const value = await settings.getItem<unknown>(SYNC_STATE_KEY);
      return sanitizeSyncState(value);
    },
    async save(state) {
      const settings = localforage.createInstance({ name });
      await settings.setItem(SYNC_STATE_KEY, state);
    },
  };
}

function sanitizeSyncState(value: unknown): CampaignCloudSyncState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const output: Record<string, CampaignCloudSyncEntry> = {};
  for (const [campaignId, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const candidate = entry as { readonly enabled?: unknown; readonly lastSyncedAt?: unknown };
    if (typeof candidate.enabled !== "boolean") continue;
    output[campaignId] = typeof candidate.lastSyncedAt === "string"
      ? { enabled: candidate.enabled, lastSyncedAt: candidate.lastSyncedAt }
      : { enabled: candidate.enabled };
  }
  return output;
}
