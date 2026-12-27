"use client";

import { useState } from "react";
import { Check, Cloud, KeyRound, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useCloudSync } from "@/features/cloud/cloud-context";
import type { OAuthAuthorizeRequest } from "@/cloud/server/oauth";

export function OAuthAuthorizeClient({ request, params }: {
  readonly request: OAuthAuthorizeRequest;
  readonly params: Readonly<Record<string, string>>;
}) {
  const cloud = useCloudSync();
  const [busy, setBusy] = useState<"register" | "signin" | "approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const redirectHost = safeHost(request.redirectUri);
  const grantedScopes = new Set(request.scope.split(/\s+/).filter(Boolean));
  const canRead = grantedScopes.has("campaigns:read");
  const canWrite = grantedScopes.has("campaigns:write");

  const run = async (action: "register" | "signin" | "approve" | "deny", work: () => Promise<void>) => {
    setBusy(action);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to complete this request");
    } finally {
      setBusy(null);
    }
  };

  const decide = (decision: "approve" | "deny") => run(decision, async () => {
    const response = await fetch("/api/oauth/approve", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ params, decision }),
    });
    const body = await response.json() as { readonly redirectUrl?: string; readonly error_description?: string; readonly error?: string };
    if (!response.ok || !body.redirectUrl) {
      throw new Error(body.error_description ?? body.error ?? "Unable to complete authorization");
    }
    setRedirecting(true);
    window.location.assign(body.redirectUrl);
  });

  return (
    <main className="relative grid min-h-svh place-items-center overflow-hidden bg-[#03040c] px-4 py-10 text-white">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(91,33,182,0.22),transparent_34%),radial-gradient(circle_at_25%_70%,rgba(139,92,246,0.12),transparent_30%),linear-gradient(145deg,#03040c,#08091b_55%,#12091c)]" aria-hidden="true" />
      <section className="relative w-full max-w-md border border-violet-200/15 bg-[#0c0b1d]/95 p-6 shadow-[0_30px_100px_rgba(0,0,0,0.7)] backdrop-blur-md">
        <p className="font-mono text-[8px] tracking-[0.24em] text-violet-200/60 uppercase">Fantassist MCP</p>
        <h1 className="mt-2 flex items-center gap-2 font-heading text-3xl leading-none text-amber-50">
          <Cloud className="size-6 text-violet-200/75" strokeWidth={1.4} aria-hidden="true" />
          {cloud.session ? `Authorize ${request.clientName}` : "Sign in to connect"}
        </h1>

        {!cloud.cloudConfigured && cloud.sessionChecked ? (
          <p className="mt-4 border border-amber-200/20 bg-amber-200/5 px-3 py-2 text-xs leading-5 text-amber-100/75">
            {cloud.configurationMessage ?? "Cloud sync is not configured on this deployment."}
          </p>
        ) : null}

        {redirecting ? (
          <p className="mt-4 text-sm leading-6 text-violet-100/60">Redirecting you back to {redirectHost}...</p>
        ) : !cloud.sessionChecked ? (
          <p className="mt-4 text-sm text-violet-100/50">Checking your Fantassist session...</p>
        ) : cloud.session ? (
          <>
            <p className="mt-3 text-sm leading-6 text-violet-100/55">
              {request.clientName} wants to access your Fantassist cloud campaigns.
            </p>

            <div className="mt-5 grid gap-3">
              {canRead ? (
                <div className="border border-violet-200/12 bg-black/20 p-4">
                  <div className="flex items-start gap-3">
                    <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-300/80" strokeWidth={1.5} aria-hidden="true" />
                    <div>
                      <p className="font-heading text-lg text-amber-50">Read campaigns and previews</p>
                      <p className="mt-1 text-xs leading-5 text-violet-100/55">
                        Allows listing your cloud-synced campaigns and rendering table previews of their scenes.
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}
              {canWrite ? (
                <div className="border border-violet-200/12 bg-black/20 p-4">
                  <div className="flex items-start gap-3">
                    <ShieldCheck className="mt-0.5 size-5 shrink-0 text-amber-200/80" strokeWidth={1.5} aria-hidden="true" />
                    <div>
                      <p className="font-heading text-lg text-amber-50">Edit scenes</p>
                      <p className="mt-1 text-xs leading-5 text-violet-100/55">
                        Allows creating scenes, adding uploaded images to asset layers, and changing image position, size, and rotation.
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}
              <p className="inline-flex items-center gap-1.5 font-mono text-[9px] tracking-[0.1em] text-emerald-200/70 uppercase">
                <Check className="size-3" aria-hidden="true" /> You can deny access at any time
              </p>
            </div>

            <p className="mt-4 flex items-center gap-2 font-mono text-[9px] tracking-[0.12em] text-violet-200/45 uppercase">
              <KeyRound className="size-3" aria-hidden="true" /> Signed in with your Fantassist passkey
            </p>
            <p className="mt-2 text-xs leading-5 text-violet-100/50">
              MCP credentials will be issued to this client and you will return to {redirectHost}.
            </p>

            <div className="mt-6 flex flex-col-reverse gap-2 border-t border-violet-200/10 pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void decide("deny")}>
                {busy === "deny" ? "Denying..." : "Deny"}
              </Button>
              <Button type="button" disabled={Boolean(busy)} onClick={() => void decide("approve")}>
                <ShieldCheck aria-hidden="true" /> {busy === "approve" ? "Connecting..." : "Allow access"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-3 text-sm leading-6 text-violet-100/55">
              Use your Fantassist passkey to sign in before authorizing {request.clientName}. No password is stored.
            </p>
            <div className="mt-5 grid gap-3">
              <Button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void run("register", async () => {
                  await cloud.register();
                })}
              >
                <KeyRound aria-hidden="true" /> {busy === "register" ? "Creating passkey..." : "Set up with a passkey"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void run("signin", async () => {
                  await cloud.signIn();
                })}
              >
                <Cloud aria-hidden="true" /> {busy === "signin" ? "Waiting for passkey..." : "Sign in with your passkey"}
              </Button>
            </div>
          </>
        )}

        {error ? <p role="alert" className="mt-4 border border-red-300/20 bg-red-500/8 px-3 py-2 text-xs leading-5 text-red-200">{error}</p> : null}
      </section>
    </main>
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the requesting app";
  }
}
