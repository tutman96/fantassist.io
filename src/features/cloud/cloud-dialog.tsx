"use client";

import { useEffect, useState } from "react";
import { Cloud, HardDriveDownload, KeyRound, LogOut, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCloudSync } from "./cloud-context";

export function CloudDialog({ open, onOpenChange }: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const cloud = useCloudSync();
  const [displayName, setDisplayName] = useState("");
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

  const register = (event: React.FormEvent) => {
    event.preventDefault();
    void run("register", async () => {
      await cloud.register(displayName);
      setDisplayName("");
      setNotice("Passkey created. You are signed in to Fantassist Cloud.");
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-h-[85svh] overflow-y-auto rounded-none border border-violet-200/15 bg-[#0c0b1d]/98 text-white shadow-[0_30px_100px_rgba(0,0,0,0.7)] sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <p className="font-mono text-[8px] tracking-[0.24em] text-blue-200/60 uppercase">Fantassist cloud</p>
          <DialogTitle className="flex items-center gap-2 font-heading text-3xl text-amber-50">
            <Cloud className="size-6 text-blue-200/75" strokeWidth={1.4} aria-hidden="true" />
            Passkey cloud sync
          </DialogTitle>
          <DialogDescription className="text-violet-100/50">
            Scenes stay in this browser until you mark a campaign for cloud sync. Sign in with a passkey to keep marked campaigns backed up in Vercel Blob.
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
                <p className="truncate font-heading text-xl text-amber-50">{cloud.session.displayName}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="rounded-none border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"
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
                  className="rounded-none text-violet-100/60"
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
                        className="shrink-0 rounded-none border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"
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
            <form onSubmit={register} className="grid gap-3 border border-violet-200/12 bg-black/15 p-4">
              <div className="flex items-center gap-2">
                <KeyRound className="size-4 text-blue-200/70" strokeWidth={1.4} aria-hidden="true" />
                <h3 className="font-heading text-xl text-amber-50">Create a passkey</h3>
              </div>
              <p className="text-xs leading-5 text-violet-100/50">Use Face ID, Touch ID, Windows Hello, or a security key. No password is stored.</p>
              <div className="grid gap-1.5">
                <Label htmlFor="cloud-passkey-name" className="font-mono text-[9px] tracking-[0.16em] text-violet-200/55 uppercase">Account name</Label>
                <Input
                  id="cloud-passkey-name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={80}
                  placeholder="Your name"
                  className="rounded-none border-violet-200/15 bg-black/25 text-violet-50"
                />
              </div>
              <Button
                type="submit"
                className="rounded-none border border-blue-200/20 bg-blue-500/75 text-blue-50 hover:bg-blue-400/80"
                disabled={Boolean(busy) || !displayName.trim()}
              >
                <KeyRound aria-hidden="true" /> {busy === "register" ? "Creating passkey..." : "Create passkey"}
              </Button>
            </form>

            <div className="flex items-center gap-3 text-[9px] tracking-[0.2em] text-violet-200/35 uppercase">
              <span className="h-px flex-1 bg-violet-200/10" /> Already have a passkey? <span className="h-px flex-1 bg-violet-200/10" />
            </div>

            <Button
              type="button"
              variant="outline"
              className="rounded-none border-violet-200/15 bg-violet-200/5 text-violet-50 hover:bg-violet-200/10"
              disabled={Boolean(busy)}
              onClick={() => void run("signin", async () => {
                await cloud.signIn();
                setNotice("Signed in to Fantassist Cloud.");
              })}
            >
              <Cloud aria-hidden="true" /> {busy === "signin" ? "Waiting for passkey..." : "Sign in with a passkey"}
            </Button>
          </div>
        )}

        {error ? <p role="alert" className="border border-red-300/20 bg-red-500/8 px-3 py-2 text-xs text-red-200">{error}</p> : null}
        {notice ? <p role="status" className="border border-blue-200/20 bg-blue-400/8 px-3 py-2 text-xs text-blue-100/80">{notice}</p> : null}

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

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown date";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
