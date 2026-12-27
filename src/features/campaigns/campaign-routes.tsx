"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, LoaderCircle, Orbit } from "lucide-react";

import { CampaignObservatory } from "@/features/campaigns/campaign-observatory";
import { useCloudSync } from "@/features/cloud/cloud-context";
import { EditorShell } from "@/features/editor/editor-shell";
import { useEditorScene } from "@/features/scenes/editor-scene-context";

export function CampaignIndexRoute() {
  const editorScene = useEditorScene();
  if (!editorScene || editorScene.status === "loading") return <RouteLoading label="Locating your campaigns" />;
  return <CampaignObservatory />;
}

export function CampaignRoute({ campaignId, justCreated = false }: {
  readonly campaignId: string;
  readonly justCreated?: boolean;
}) {
  const router = useRouter();
  const editorScene = useEditorScene();
  const cloud = useCloudSync();
  const localExists = editorScene?.campaigns.some((campaign) => campaign.id === campaignId) ?? false;
  const cloudExists = cloud.cloudCampaigns.some((campaign) => campaign.id === campaignId);
  const cloudPending = !cloud.sessionChecked || (Boolean(cloud.session) && !cloud.cloudListLoaded);
  const exists = localExists || cloudExists;

  useEffect(() => {
    if (!editorScene || editorScene.status === "loading") return;
    if (!localExists && cloudPending) return;
    if (!exists) {
      router.replace("/campaigns");
      return;
    }
    if (localExists && editorScene.activeCampaignId !== campaignId) {
      void editorScene.selectCampaign(campaignId).catch(() => router.replace("/campaigns"));
    }
  }, [campaignId, editorScene, localExists, cloudPending, exists, router]);

  if (!editorScene || editorScene.status === "loading" || !exists) {
    if (editorScene && !localExists && cloudPending) return <RouteLoading label="Checking cloud campaigns" />;
    return <RouteLoading label="Opening campaign atlas" />;
  }
  return <CampaignObservatory campaignId={campaignId} justCreated={justCreated} />;
}

export function SceneEditorRoute({ campaignId, sceneId }: {
  readonly campaignId: string;
  readonly sceneId: string;
}) {
  const router = useRouter();
  const editorScene = useEditorScene();
  const cloud = useCloudSync();
  const key = `${campaignId}/${sceneId}`;
  const exists = editorScene?.scenes.some((scene) => scene.key === key) ?? false;
  const cloudHasScene = cloud.cloudCampaigns.some((campaign) =>
    campaign.id === campaignId && campaign.scenes.some((scene) => scene.key === key));
  const cloudPending = !cloud.sessionChecked || (Boolean(cloud.session) && !cloud.cloudListLoaded);
  const [pullError, setPullError] = useState<string | null>(null);
  const attemptedPullKey = useRef<string | null>(null);

  useEffect(() => {
    if (!editorScene || editorScene.status === "loading") return;
    if (exists) {
      if (editorScene.activeSceneKey !== key) {
        void editorScene.selectScene(key).catch(() => router.replace(`/campaigns/${encodeURIComponent(campaignId)}`));
      }
      return;
    }
    if (cloudPending) return;
    if (!cloudHasScene) {
      router.replace(`/campaigns/${encodeURIComponent(campaignId)}`);
      return;
    }
    if (attemptedPullKey.current === key) return;
    attemptedPullKey.current = key;
    setPullError(null);
    void cloud.pullScene(campaignId, key).catch((cause: unknown) => {
      setPullError(cause instanceof Error ? cause.message : "Unable to download this scene from the cloud");
    });
  }, [campaignId, editorScene, exists, cloudPending, cloudHasScene, key, cloud, router]);

  if (pullError) {
    return (
      <main className="relative grid min-h-svh place-items-center overflow-hidden bg-[#03040c] px-6 text-white">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,rgba(91,33,182,0.2),transparent_32%),linear-gradient(145deg,#03040c,#08091b_55%,#12091c)]" />
        <div className="relative grid max-w-md justify-items-center gap-4 border border-red-300/20 bg-red-500/8 p-6 text-center">
          <p className="font-mono text-[9px] tracking-[0.22em] text-red-200/70 uppercase">Cloud download failed</p>
          <p role="alert" className="text-sm leading-6 text-red-100/80">{pullError}</p>
          <Link href={`/campaigns/${encodeURIComponent(campaignId)}`} className="inline-flex items-center gap-1.5 border border-violet-200/20 bg-violet-200/5 px-3 py-2 font-mono text-[9px] tracking-[0.16em] text-violet-100/70 uppercase transition hover:bg-violet-200/10 hover:text-white">
            <ArrowLeft className="size-3" aria-hidden="true" /> Back to campaign
          </Link>
        </div>
      </main>
    );
  }

  if (!editorScene || editorScene.status === "loading" || !exists || editorScene.activeSceneKey !== key) {
    const label = !exists && cloudHasScene && !cloudPending
      ? "Downloading scene from cloud"
      : !exists && cloudPending
        ? "Checking cloud campaigns"
        : "Calibrating scene workspace";
    return <RouteLoading label={label} />;
  }
  return <EditorShell />;
}

export function RouteLoading({ label = "Reading the campaign archive" }: { readonly label?: string }) {
  return (
    <main className="relative grid min-h-svh place-items-center overflow-hidden bg-[#03040c] text-white">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,rgba(91,33,182,0.2),transparent_32%),linear-gradient(145deg,#03040c,#08091b_55%,#12091c)]" />
      <div className="relative grid justify-items-center gap-4">
        <span className="relative grid size-14 place-items-center border border-violet-200/15 bg-violet-200/5">
          <Orbit className="size-7 text-violet-100/50" strokeWidth={1.2} aria-hidden="true" />
          <LoaderCircle className="absolute -inset-2 size-[4.5rem] animate-spin text-blue-300/25 motion-reduce:animate-none" strokeWidth={0.7} aria-hidden="true" />
        </span>
        <p className="font-mono text-[9px] tracking-[0.22em] text-violet-100/55 uppercase">{label}</p>
      </div>
    </main>
  );
}
