"use client";

import { useEffect, useState } from "react";
import { Cloud, CloudCheck, CloudOff, RefreshCw, Share2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useEditorScene } from "@/features/scenes/editor-scene-context";
import { useCloudSync } from "./cloud-context";

export function CloudSyncDetailsDialog({ open, onOpenChange, campaignId, onRequireSignIn }: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly campaignId: string;
  readonly onRequireSignIn: () => void;
}) {
  const cloud = useCloudSync();
  const editorScene = useEditorScene();
  const campaign = editorScene?.campaigns.find((item) => item.id === campaignId);
  const [busy, setBusy] = useState<"enable" | "disable" | "sync" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const entry = cloud.syncState[campaignId];
  const enabled = entry?.enabled ?? false;
  const syncing = Boolean(cloud.syncing[campaignId]);
  const syncError = cloud.syncErrors[campaignId];
  const summary = cloud.cloudCampaigns.find((item) => item.id === campaignId) ?? null;
  const sessionUserId = cloud.session?.id ?? null;
  const refresh = cloud.refreshCloudCampaigns;

  useEffect(() => {
    if (!open || !sessionUserId) return;
    void refresh().catch(() => undefined);
  }, [open, sessionUserId, refresh]);

  const run = async (action: "enable" | "disable" | "sync", work: () => Promise<void>) => {
    setBusy(action);
    setError(null);
    try {
      await work();
      if (action === "disable") onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update cloud sync");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (busy) return;
      if (!next) {
        setError(null);
        setBusy(null);
      }
      onOpenChange(next);
    }}>
      <DialogContent className="max-h-[85svh] overflow-y-auto rounded-none border border-violet-200/15 bg-[#0c0b1d]/98 text-white shadow-[0_30px_100px_rgba(0,0,0,0.7)] sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <p className="font-mono text-[8px] tracking-[0.24em] text-blue-200/60 uppercase">Cloud sync</p>
          <DialogTitle className="flex items-center gap-2 font-heading text-3xl text-amber-50">
            <Cloud className="size-6 text-blue-200/75" strokeWidth={1.4} aria-hidden="true" />
            {campaign?.name ?? "Campaign sync"}
          </DialogTitle>
          <DialogDescription className="text-violet-100/50">
            Control how this campaign is backed up and moved between devices.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <section className="border border-violet-200/12 bg-black/20 p-4" aria-label="Sync status">
            <div className="flex items-start gap-3">
              {enabled ? (
                <CloudCheck className={`mt-0.5 size-5 shrink-0 ${syncError ? "text-red-300" : "text-emerald-300/85"}`} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <CloudOff className="mt-0.5 size-5 shrink-0 text-violet-200/45" strokeWidth={1.5} aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-heading text-xl text-amber-50">
                  {enabled ? (syncing ? "Syncing this campaign..." : "Cloud sync is on") : "Cloud sync is off"}
                </p>
                <p className="mt-1 text-xs leading-5 text-violet-100/55">
                  {enabled
                    ? "Campaign details, scenes, scene metadata, and media sync automatically after changes. This campaign can be restored on another device."
                    : "This campaign only lives on this computer. Enable cloud sync to back it up and move between devices."}
                </p>
                {enabled && entry?.lastSyncedAt ? (
                  <p className="mt-2 font-mono text-[9px] tracking-[0.12em] text-violet-200/45 uppercase">
                    Last synced {new Date(entry.lastSyncedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                  </p>
                ) : null}
                {summary && enabled ? (
                  <p className="mt-1 font-mono text-[9px] tracking-[0.12em] text-violet-200/45 uppercase">
                    Cloud copy: {summary.sceneCount} {summary.sceneCount === 1 ? "scene" : "scenes"} · {summary.assetCount} {summary.assetCount === 1 ? "asset" : "assets"} · {formatBytes(summary.totalBytes)}
                  </p>
                ) : null}
                {(error ?? syncError) ? <p role="alert" className="mt-2 text-xs leading-5 text-red-200">{error ?? syncError}</p> : null}
              </div>
            </div>
            {cloud.session ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {enabled ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-none border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"
                      disabled={Boolean(busy) || syncing}
                      onClick={() => void run("sync", () => cloud.syncCampaign(campaignId))}
                    >
                      <RefreshCw className={syncing ? "animate-spin" : undefined} aria-hidden="true" />
                      {syncing ? "Syncing..." : "Sync now"}
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    className="rounded-none border border-blue-200/20 bg-blue-500/75 text-blue-50 hover:bg-blue-400/80"
                    disabled={Boolean(busy)}
                    onClick={() => void run("enable", () => cloud.toggleCampaignSync(campaignId))}
                  >
                    <Cloud aria-hidden="true" /> {busy === "enable" ? "Enabling..." : "Enable cloud sync"}
                  </Button>
                )}
              </div>
            ) : (
              <div className="mt-4">
                <p className="mb-3 text-xs leading-5 text-violet-100/50">Sign in to manage cloud sync for this campaign.</p>
                <Button
                  type="button"
                  className="rounded-none border border-blue-200/20 bg-blue-500/75 text-blue-50 hover:bg-blue-400/80"
                  onClick={() => {
                    onOpenChange(false);
                    onRequireSignIn();
                  }}
                >
                  <Cloud aria-hidden="true" /> Sign in to cloud sync
                </Button>
              </div>
            )}
          </section>

          <section className="flex gap-3 border border-violet-200/12 bg-black/15 p-4" aria-label="Sharing">
            <Share2 className="mt-0.5 size-5 shrink-0 text-violet-200/55" strokeWidth={1.5} aria-hidden="true" />
            <div>
              <p className="font-heading text-lg text-amber-50">Sharing is coming</p>
              <p className="mt-1 text-xs leading-5 text-violet-100/55">Later you will be able to share a cloud-synced campaign with players or co-game masters.</p>
            </div>
          </section>

          {enabled && cloud.session ? (
            <section className="border border-red-300/20 bg-red-500/5 p-4" aria-label="Disable cloud sync">
              <p className="font-heading text-lg text-red-100">Disable cloud sync</p>
              <p className="mt-1 text-xs leading-5 text-red-100/65">
                Disabling cloud sync removes this campaign&apos;s cloud copy, including its uploaded scenes and media. Other devices will no longer be able to restore it. Local data on this computer is not affected.
              </p>
              <div className="mt-4">
                <Button
                  type="button"
                  variant="destructive"
                  className="rounded-none"
                  disabled={Boolean(busy)}
                  onClick={() => void run("disable", () => cloud.toggleCampaignSync(campaignId))}
                >
                  <CloudOff aria-hidden="true" /> {busy === "disable" ? "Disabling..." : "Disable sync"}
                </Button>
              </div>
            </section>
          ) : null}
        </div>

        <DialogFooter className="-mx-4 -mb-4 rounded-none border-violet-200/10 bg-violet-200/4">
          <Button type="button" variant="ghost" className="rounded-none" disabled={Boolean(busy)} onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
