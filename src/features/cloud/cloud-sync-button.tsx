"use client";

import { useState } from "react";
import { Cloud, CloudCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useCloudSync } from "./cloud-context";
import { CloudSyncDetailsDialog } from "./cloud-sync-details-dialog";

export function CloudSyncButton({ campaignId, onRequireSignIn }: {
  readonly campaignId: string;
  readonly onRequireSignIn: () => void;
}) {
  const cloud = useCloudSync();
  const [open, setOpen] = useState(false);
  const entry = cloud.syncState[campaignId];
  const enabled = entry?.enabled ?? false;
  const syncing = Boolean(cloud.syncing[campaignId]);
  const error = cloud.syncErrors[campaignId];
  const signedIn = Boolean(cloud.session);

  const openDetails = () => {
    if (!signedIn) {
      onRequireSignIn();
      return;
    }
    setOpen(true);
  };

  const status = error
    ? error
    : syncing
      ? "Syncing campaign..."
      : enabled && entry?.lastSyncedAt
        ? `Synced ${new Date(entry.lastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : null;

  return (
    <>
      <div className="flex flex-col items-end gap-1">
        <Button
          type="button"
          variant="outline"
          aria-pressed={enabled}
          aria-haspopup="dialog"
          title="Cloud sync settings"
          className={`rounded-none ${enabled
            ? "border-blue-300/40 bg-blue-400/15 text-blue-50 hover:bg-blue-400/20"
            : "border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"}`}
          onClick={openDetails}
        >
          {enabled ? <CloudCheck aria-hidden="true" /> : <Cloud aria-hidden="true" />}
          {syncing ? "Syncing..." : enabled ? "Cloud sync on" : signedIn ? "Cloud sync" : "Sign in to sync"}
        </Button>
        {status ? (
          <span role={error ? "alert" : "status"} className={`max-w-56 truncate font-mono text-[8px] tracking-[0.08em] uppercase ${error ? "text-red-300" : "text-violet-200/40"}`}>
            {status}
          </span>
        ) : null}
      </div>
      <CloudSyncDetailsDialog
        open={open}
        onOpenChange={setOpen}
        campaignId={campaignId}
        onRequireSignIn={onRequireSignIn}
      />
    </>
  );
}
