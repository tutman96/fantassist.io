"use client";

import { useState } from "react";
import { Cloud, CloudCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useCloudSync } from "./cloud-context";

export function CloudSyncButton({ campaignId, onRequireSignIn }: {
  readonly campaignId: string;
  readonly onRequireSignIn: () => void;
}) {
  const cloud = useCloudSync();
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const entry = cloud.syncState[campaignId];
  const enabled = entry?.enabled ?? false;
  const syncing = Boolean(cloud.syncing[campaignId]);
  const error = actionError ?? cloud.syncErrors[campaignId];
  const signedIn = Boolean(cloud.session);

  const toggle = async () => {
    if (!signedIn) {
      onRequireSignIn();
      return;
    }
    setPending(true);
    setActionError(null);
    try {
      await cloud.toggleCampaignSync(campaignId);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Unable to change cloud sync");
    } finally {
      setPending(false);
    }
  };

  const status = error
    ? error
    : syncing || pending
      ? "Syncing campaign..."
      : enabled && entry?.lastSyncedAt
        ? `Synced ${new Date(entry.lastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : null;

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        aria-pressed={enabled}
        className={`rounded-none ${enabled
          ? "border-blue-300/40 bg-blue-400/15 text-blue-50 hover:bg-blue-400/20"
          : "border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"}`}
        disabled={pending}
        onClick={() => void toggle()}
      >
        {enabled ? <CloudCheck aria-hidden="true" /> : <Cloud aria-hidden="true" />}
        {syncing || pending ? "Syncing..." : enabled ? "Cloud sync on" : signedIn ? "Cloud sync" : "Sign in to sync"}
      </Button>
      {status ? (
        <span role={error ? "alert" : "status"} className={`max-w-56 truncate font-mono text-[8px] tracking-[0.08em] uppercase ${error ? "text-red-300" : "text-violet-200/40"}`}>
          {status}
        </span>
      ) : null}
    </div>
  );
}
