# ADR 0011: V2 Video Assets

## Status

Accepted. Supersedes the deferred browser video texture follow-up in ADR 0001.

## Context

The v1 protobuf schema already distinguishes image and video assets and stores an optional video volume. V1 created video assets from the same file dialog used for images, played them through a DOM video element, and exposed a table-only audio toggle. The initial v2 rebuild projected only image records so unedited video data round-tripped without rendering. The asset upload action accepted images only.

Video files must remain portable through the existing `asset_file` store, `.scene` exports, and campaign tar exports. The engine, persistence adapter, and display transport must stay independent of browser decoding objects, and every scene target must continue sharing the production render pipeline.

## Decision

- The engine document models an asset `type` as `image` or `video` and carries an optional video `volume`. Video volume is a typed, undoable engine command (`asset.volume`) validated between 0 and 1. Images reject volume changes.
- The existing **Add asset** file input accepts `image/*` and `video/*`. Image dimensions decode with `createImageBitmap`; video dimensions decode from an `HTMLVideoElement`'s metadata. The original `File` is stored in `asset_file`, and v1 persistence writes asset type `1`, pixel size, transform, calibration, and optional volume. Scene export and import continue embedding and remapping both media kinds.
- The v1 adapter projects image and video records in asset paint order. Patching updates both kinds and preserves unknown v1 fields. Removing an asset from the engine document removes its corresponding v1 record regardless of media type.
- The renderer media loader returns an upload source for either media kind. Images remain one-shot `ImageBitmap` uploads disposed immediately after copying into the GPU texture. Videos are detached looping `HTMLVideoElement` sources whose current frame is uploaded with `GPUQueue.copyExternalImageToTexture` into the same `rgba8unorm-srgb` texture format used by images.
- Video sources stay alive with their GPU texture while the asset exists and are attached as hidden, non-interactive media elements so browser playback and event delivery remain reliable. Scene renders feed asset and layer visibility plus the scene volume into the source. Animation demand is enabled only while a visible video asset is playing, so static scenes still render on demand. Editor previews stay muted; player-table output plays at the stored volume. If autoplay policy blocks audible playback, the source falls back to muted playback and retries unmuting on the first pointer or key gesture.
- Looping is owned explicitly by the media source instead of relying on the native `loop` property: the `ended` event seeks to zero and restarts playback, and render updates recover paused or end-stalled videos. Animation demand stays active for an undisposed, error-free video source even while its `readyState` briefly dips during a loop seek or buffering, so the render loop continues updating the GPU texture across loop boundaries.
- The asset executor owns media upload sources after a successful handoff, replaces old textures and sources atomically, and disposes them on replacement or renderer teardown. The browser renderer no longer closes upload sources immediately after initial texture creation.
- The editor layer thumbnail and calibration dialog preview video files. The background thumbnail worker has no DOM video decoder, so video assets use the deterministic fallback texture in cached campaign thumbnails.

## Consequences

- Existing v1 scenes with video assets become editable and render in v2 without rewriting unrelated v1 data.
- Uploading videos uses the same toolbar button and layer workflow as images.
- Video playback requires browser media codecs and WebGPU external-image upload support; decode failures degrade to the fallback texture without corrupting scene data.
- Video scenes drive continuous rendering while visible and return to on-demand rendering when hidden, removed, or paused.
