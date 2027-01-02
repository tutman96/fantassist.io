# ADR 0012: Passkey Authentication And Opt-In Vercel Blob Campaign Sync

## Status

Accepted.

## Context

Fantassist is local-first and keeps all campaign, scene, and media data in browser IndexedDB. Some game masters want to move between devices without exporting and importing `.scene` archives, but normal local use must remain account-free and work without any backend.

The cloud mode needs three properties:

- Signing in should not introduce passwords; browsers and operating systems already provide passkey synchronization through WebAuthn.
- Campaigns should only leave the browser when the user explicitly marks that campaign for cloud sync.
- Cloud files should be private to the signed-in user, while still using Vercel-native storage instead of a separate database.

## Decision

### Optional cloud mode

`CloudSyncProvider` wraps the campaign observatory and editor routes inside the existing `EditorSceneProvider`. When no cloud session exists, all existing IndexedDB behavior is unchanged. Cloud features require only a Vercel Blob store and `FANTASSIST_AUTH_SECRET`; without them the UI reports that cloud sync is not configured and local editing continues to work.

### Passkeys with SimpleWebAuthn and Vercel Blob

`@simplewebauthn/server` generates registration and authentication options and verifies responses. `@simplewebauthn/browser` drives the native passkey prompts. Discoverable credentials are required, so sign-in is a single passkey prompt with no username field.

Because there is no server database, Vercel Blob is also the identity store:

- `fantassist/auth/users/<userId>.json` stores the display name and registered passkeys, including each passkey's public key and signature counter.
- `fantassist/auth/credentials/<credentialId>.json` indexes a credential ID to its user ID for discoverable sign-in lookups.

Challenges are not stored server-side. They are placed in a short-lived, HMAC-signed, `HttpOnly` cookie bound to the registration or authentication purpose. Verified sessions use a separate 30-day HMAC-signed `HttpOnly` cookie containing only the user ID. `FANTASSIST_AUTH_SECRET` signs both; `BLOB_READ_WRITE_TOKEN` is used as a fallback secret when no explicit value is set on Vercel. Development falls back to a fixed local secret when no blob store is configured.

### Per-campaign cloud snapshots

Blob storage is organized under `fantassist/users/<userId>/campaigns/<campaignId>/`:

- `manifest.json` records the campaign name, scene entries (key, name, version, size, optional asset-visibility metadata), and asset entries (ID, content key, media type, size, optional display name).
- `scenes/<sceneId>.bin` stores the unchanged protobuf scene bytes.
- `assets/<encodedAssetId>` stores the original media file.

The local consumer setting `cloud_sync_campaigns` in the existing `settings` store remembers which campaigns are marked for sync. Campaign IDs, scene IDs, asset IDs, protobuf versions, and metadata formats are unchanged, so pulling from the cloud restores records that remain compatible with local Fantassist and `.scene` export.

Marking a campaign enables automatic snapshots after committed scene saves and campaign or scene metadata changes. Syncing uploads only scenes whose version or size changed and assets whose size or media type changed, then writes a new manifest. The manifest route validates that every referenced blob exists, writes the manifest, and deletes stale blobs under that campaign prefix.

Sync state stores the last known synchronized remote scene keys and asset IDs as a baseline. Remote-only scenes or assets that are absent locally but not part of that baseline are treated as remote additions (for example scenes created or edited through MCP): they are preserved in the manifest, downloaded into local storage, and included in the new baseline. Local deletion propagates to the cloud only when the missing local object was part of the baseline. If a remote scene has a higher version than the local record, sync reconciles by downloading the newer remote revision instead of overwriting it. Because the browser can write while MCP or another browser changes the manifest, manifest PUTs include the `expectedUpdatedAt` value they read; the route returns `409` when it no longer matches, and the client retries the merge up to three times. Turning cloud sync off waits for an in-flight snapshot, deletes the campaign prefix, and clears the local sync marker.

Assets upload directly from the browser to Vercel Blob through `/api/cloud/upload`. The upload route requires a valid session and issues presigned upload URLs constrained to the signed-in user's campaign prefix and the expected asset path. Scene bytes and manifests use authenticated JSON/binary route handlers because they are small and need server-side validation.

### Restoring on another browser

Signing in lists the user's cloud campaigns. Restoring a campaign downloads missing assets, creates or updates the local campaign, and restores cloud scenes that are newer than the local copy. The currently open editor scene is never overwritten during a restore; it is updated only after leaving it. Restored campaigns are marked for cloud sync so subsequent edits continue backing up.

Local IndexedDB remains the source of truth for an open editor. Cloud sync is snapshot-based with baseline-aware merge at the scene/asset level; concurrent edits to the same scene version or asset still follow last-write-safe reconciliation, while remote-only additions are preserved instead of being interpreted as local deletions.

### Private blob access

Blob reads and writes default to `access: "private"`, so scene and media URLs are not publicly readable. Deployments with a public-only Blob store can set `NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS=public`; this intentionally makes the blob URLs public and is not recommended for private campaign data.

## Configuration

- Vercel Blob OIDC credentials from a connected Blob store: `BLOB_STORE_ID`, `VERCEL_OIDC_TOKEN` (injected by Vercel or fetched with `vercel env pull` for local development), and `BLOB_WEBHOOK_PUBLIC_KEY` for presigned browser uploads. Static-token connections can still use `BLOB_READ_WRITE_TOKEN` instead.
- `FANTASSIST_AUTH_SECRET`: a long random string used to sign sessions and passkey challenges.
- `NEXT_PUBLIC_FANTASSIST_BLOB_ACCESS`: optional, defaults to `private`.

## Consequences

- Local-first editing, existing IndexedDB databases, and `.scene` interoperability are unchanged.
- Cloud backups are explicitly opt-in per campaign and require passkey sign-in.
- Account and credential metadata shares the Blob store with campaign data; there is still no separate database.
- The blob layout is an implementation detail of this application, but path prefixes and manifest schema are versioned in `src/cloud/contracts.ts`.
- `putRestoredScene` can write a newer cloud scene without requiring consecutive local version increments while preserving the stored protobuf version.
