"use client";

import { useEffect, useState } from "react";
import { Cloud, HardDriveDownload, KeyRound, LogOut, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCloudSync } from "./cloud-context";

export function CloudDialog({ open, onOpenChange, onAuthenticated }: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAuthenticated?: () => void;
}) {
  const cloud = useCloudSync();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = cloud.refreshCloudCampaigns;
  const sessionUserId = cloud.session?.id ?? null;
  useEffect(() => {
    if (!open || !sessionUserId) return;
    void refresh().catch(() => undefined);
  }, [open, sessionUserId, refresh]);

  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Cloud request failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <p className="font-mono text-[8px] tracking-[0.24em] text-violet-200/60 uppercase">Fantassist cloud</p>
          <DialogTitle className="flex items-center gap-2">
            <Cloud className="size-6 text-violet-200/75" strokeWidth={1.4} aria-hidden="true" />
            Cloud sync
          </DialogTitle>
          <DialogDescription>
            Scenes stay in this browser until you mark a campaign for cloud sync. Sign in to keep marked campaigns backed up.
          </DialogDescription>
        </DialogHeader>

        {!cloud.cloudConfigured && cloud.sessionChecked ? (
          <p className="border border-amber-200/20 bg-amber-200/5 px-3 py-2 text-xs leading-5 text-amber-100/75">
            {cloud.configurationMessage ?? "Cloud sync is not configured on this deployment."}
          </p>
        ) : null}

        {!cloud.sessionChecked ? (
          <p className="py-6 text-sm text-violet-100/50">Checking cloud session...</p>
        ) : cloud.session ? (
          <div className="grid gap-5">
            <div className="flex items-center justify-between gap-3 border border-violet-200/12 bg-black/20 px-3 py-3">
              <div className="min-w-0">
                <p className="font-mono text-[8px] tracking-[0.18em] text-violet-200/45 uppercase">Signed in</p>
                <p className="truncate font-heading text-xl text-amber-50">Cloud sync is connected</p>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void run("signout", async () => {
                  await cloud.signOut();
                  setNotice("Signed out. Cloud sync is paused on this browser.");
                })}
              >
                <LogOut aria-hidden="true" /> Sign out
              </Button>
            </div>

            <section className="grid gap-3" aria-label="Cloud campaigns">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-[9px] tracking-[0.2em] text-violet-200/55 uppercase">
                  Cloud campaigns / {cloud.cloudCampaigns.length.toString().padStart(2, "0")}
                </h3>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={Boolean(busy) || cloud.cloudListLoading}
                  onClick={() => void run("refresh", async () => { await cloud.refreshCloudCampaigns(); })}
                >
                  <RefreshCw className={cloud.cloudListLoading ? "animate-spin" : undefined} aria-hidden="true" /> Refresh
                </Button>
              </div>
              {cloud.cloudListError ? <p role="alert" className="text-xs text-red-300">{cloud.cloudListError}</p> : null}
              {cloud.cloudCampaigns.length === 0 && !cloud.cloudListLoading ? (
                <p className="border border-dashed border-violet-200/12 px-3 py-5 text-center text-sm text-violet-100/45">
                  No campaigns are stored in the cloud yet. Mark a campaign for cloud sync from its campaign page.
                </p>
              ) : (
                <div className="grid gap-2">
                  {cloud.cloudCampaigns.map((campaign) => (
                    <div key={campaign.id} className="flex items-center justify-between gap-3 border border-violet-200/10 bg-black/15 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate font-heading text-lg text-amber-50">{campaign.name}</p>
                        <p className="font-mono text-[8px] tracking-[0.12em] text-violet-200/45 uppercase">
                          {campaign.sceneCount} {campaign.sceneCount === 1 ? "scene" : "scenes"} · {formatBytes(campaign.totalBytes)} · {formatDate(campaign.updatedAt)}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={Boolean(busy)}
                        onClick={() => void run(`pull:${campaign.id}`, async () => {
                          const result = await cloud.pullCampaign(campaign.id);
                          setNotice(`Restored ${campaign.name}: ${result.scenesUpdated} ${result.scenesUpdated === 1 ? "scene" : "scenes"} updated, ${result.assetsDownloaded} ${result.assetsDownloaded === 1 ? "asset" : "assets"} downloaded.`);
                        })}
                      >
                        <HardDriveDownload aria-hidden="true" />
                        {busy === `pull:${campaign.id}` ? "Restoring..." : "Restore"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="grid gap-5">
            <div className="grid gap-3 border border-violet-200/12 bg-black/15 p-4">
              <div className="flex items-center gap-2">
                <KeyRound className="size-4 text-blue-200/70" strokeWidth={1.4} aria-hidden="true" />
                <h3 className="font-heading text-xl text-amber-50">Set up cloud sync</h3>
              </div>
              <p className="text-xs leading-5 text-violet-100/50">Use Face ID, Touch ID, Windows Hello, or a security key. No password is stored.</p>
              <Button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void run("register", async () => {
                  await cloud.register();
                  setNotice("Cloud sync is ready on this browser.");
                  onAuthenticated?.();
                })}
              >
                <KeyRound aria-hidden="true" /> {busy === "register" ? "Creating passkey..." : "Continue"}
              </Button>
            </div>

            <div className="flex items-center gap-3 text-[9px] tracking-[0.2em] text-violet-200/35 uppercase">
              <span className="h-px flex-1 bg-violet-200/10" /> Already set up? <span className="h-px flex-1 bg-violet-200/10" />
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={Boolean(busy)}
              onClick={() => void run("signin", async () => {
                await cloud.signIn();
                setNotice("Cloud sync is connected on this browser.");
                onAuthenticated?.();
              })}
            >
              <Cloud aria-hidden="true" /> {busy === "signin" ? "Waiting for passkey..." : "Sign in"}
            </Button>
          </div>
        )}

        {error ? <p role="alert" className="border border-red-300/20 bg-red-500/8 px-3 py-2 text-xs text-red-200">{error}</p> : null}
        {notice ? <p role="status" className="border border-violet-200/20 bg-violet-400/8 px-3 py-2 text-xs text-violet-100/80">{notice}</p> : null}

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => onOpenChange(false)}>Close</Button>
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

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown date";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
