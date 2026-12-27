import { headers } from "next/headers";
import Link from "next/link";

import { createVercelBlobStore } from "@/cloud/server/blob-store";
import { CloudNotConfiguredError, requireCloudConfiguration } from "@/cloud/server/config";
import { originFromHeaders } from "@/cloud/server/http";
import { OAuthError, validateAuthorizationRequest } from "@/cloud/server/oauth";
import { OAuthAuthorizeClient } from "@/features/oauth/oauth-authorize-client";

export const dynamic = "force-dynamic";

const PROVIDER_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "resource",
  "state",
] as const;

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  let query: Record<string, string | string[] | undefined>;
  try {
    query = await searchParams;
  } catch {
    query = {};
  }
  const raw: Record<string, string | undefined> = {};
  const params: Record<string, string> = {};
  for (const key of PROVIDER_PARAMS) {
    const value = query[key];
    const resolved = typeof value === "string" ? value : Array.isArray(value) ? value[0] : undefined;
    if (resolved !== undefined) {
      raw[key] = resolved;
      params[key] = resolved;
    }
  }

  let request: Awaited<ReturnType<typeof validateAuthorizationRequest>> | null = null;
  let failure: string | null = null;
  try {
    requireCloudConfiguration();
    const origin = originFromHeaders(await headers());
    request = await validateAuthorizationRequest(createVercelBlobStore(), raw, origin);
  } catch (error) {
    failure = error instanceof CloudNotConfiguredError || error instanceof OAuthError
      ? error.message
      : "Unable to start the Fantassist authorization request.";
  }
  if (request) return <OAuthAuthorizeClient request={request} params={params} />;
  return (
    <main className="relative grid min-h-svh place-items-center overflow-hidden bg-[#03040c] px-4 py-10 text-white">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(91,33,182,0.22),transparent_34%),linear-gradient(145deg,#03040c,#08091b_55%,#12091c)]" aria-hidden="true" />
      <section className="relative w-full max-w-md border border-red-300/20 bg-[#0c0b1d]/95 p-6 shadow-[0_30px_100px_rgba(0,0,0,0.7)] backdrop-blur-md">
        <p className="font-mono text-[8px] tracking-[0.24em] text-red-200/70 uppercase">Fantassist MCP</p>
        <h1 className="mt-2 font-heading text-3xl leading-none text-amber-50">Authorization request failed</h1>
        <p role="alert" className="mt-4 border border-red-300/20 bg-red-500/8 px-3 py-2 text-xs leading-5 text-red-200">{failure ?? "Unable to start the Fantassist authorization request."}</p>
        <div className="mt-6 flex justify-end border-t border-violet-200/10 pt-4">
          <Link href="/" className="inline-flex h-8 items-center border border-violet-200/15 bg-violet-200/5 px-2.5 text-sm font-medium text-violet-50 transition hover:border-violet-200/30 hover:bg-violet-200/10 hover:text-white">
            Return to Fantassist
          </Link>
        </div>
      </section>
    </main>
  );
}
