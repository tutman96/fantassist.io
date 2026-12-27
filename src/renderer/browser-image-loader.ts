import type { Gpu, Texture } from "vgpu";

import type { MediaAssetLoader, MediaTextureUpload } from "@/renderer/image-texture";

export interface BrowserMediaLoaderOptions {
  readonly audible?: boolean;
}

export function createBrowserImageLoader(
  getAsset: (assetId: string) => Promise<File | null>,
  options: BrowserMediaLoaderOptions = {}
): MediaAssetLoader {
  const loadMedia: MediaAssetLoader["loadMedia"] = async (assetId, loadOptions) => {
    const file = await getAsset(assetId);
    if (!file) return null;
    if (file.type.startsWith("image/")) return loadImageFile(file);
    if (file.type.startsWith("video/")) {
      return loadVideoFile(file, options.audible === true, loadOptions?.volume ?? 1);
    }
    return null;
  };
  return {
    loadMedia,
    loadImage(assetId) {
      return loadMedia(assetId);
    },
  };
}

export const createBrowserMediaLoader = createBrowserImageLoader;

async function loadImageFile(file: File): Promise<MediaTextureUpload | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
      premultiplyAlpha: "none",
      colorSpaceConversion: "default",
    });
  } catch {
    return null;
  }
  let disposed = false;
  return {
    width: bitmap.width,
    height: bitmap.height,
    upload(gpu, texture: Texture) {
      if (disposed) throw new Error("Image upload source is disposed");
      gpu.gpu.queue.copyExternalImageToTexture(
        { source: bitmap, flipY: false },
        { texture: texture.gpu, colorSpace: "srgb", premultipliedAlpha: false },
        [bitmap.width, bitmap.height, 1]
      );
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      bitmap.close();
    },
  };
}

async function loadVideoFile(
  file: File,
  audible: boolean,
  initialVolume: number
): Promise<MediaTextureUpload | null> {
  if (typeof document === "undefined") return null;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.playsInline = true;
  video.muted = true;
  video.loop = false;
  attachVideoSource(video);
  video.src = url;

  try {
    await waitForVideoFrame(video);
  } catch {
    disposeVideoSource(video, url);
    return null;
  }
  if (video.videoWidth < 1 || video.videoHeight < 1) {
    disposeVideoSource(video, url);
    return null;
  }
  video.loop = false;
  video.removeAttribute("loop");

  const width = video.videoWidth;
  const height = video.videoHeight;
  let disposed = false;
  let visible = true;
  let desiredVolume = clampVolume(initialVolume);
  let audioBlocked = false;
  let removeAudioUnlock: (() => void) | undefined;
  let lastObservedTime = 0;
  let lastProgressAt = 0;

  const clearAudioUnlock = () => {
    removeAudioUnlock?.();
    removeAudioUnlock = undefined;
  };

  const installAudioUnlock = () => {
    if (removeAudioUnlock || disposed || typeof document === "undefined") return;
    const unlock = () => {
      clearAudioUnlock();
      if (disposed || !visible || !audible || desiredVolume <= 0) return;
      audioBlocked = false;
      video.muted = false;
      video.volume = desiredVolume;
      void video.play().catch(() => {
        if (disposed || !visible) return;
        audioBlocked = true;
        video.muted = true;
        installAudioUnlock();
      });
    };
    document.addEventListener("pointerdown", unlock, true);
    document.addEventListener("keydown", unlock, true);
    removeAudioUnlock = () => {
      document.removeEventListener("pointerdown", unlock, true);
      document.removeEventListener("keydown", unlock, true);
    };
  };

  const startPlayback = () => {
    if (disposed || !visible) return;
    video.volume = desiredVolume;
    if (!audible || desiredVolume <= 0) {
      video.muted = true;
      void video.play().catch(() => undefined);
      return;
    }
    video.muted = false;
    void video.play().catch(() => {
      if (disposed || !visible || desiredVolume <= 0) return;
      audioBlocked = true;
      video.muted = true;
      void video.play().catch(() => undefined);
      installAudioUnlock();
    });
  };

  const restartPlayback = () => {
    if (disposed || !visible) return;
    if (video.ended) {
      try {
        video.currentTime = 0;
      } catch {
        return;
      }
    }
    startPlayback();
  };
  const handleEnded = () => restartPlayback();
  video.addEventListener("ended", handleEnded);

  const copyFrame = (gpu: Gpu, texture: Texture) => {
    if (disposed || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth < 1) {
      return false;
    }
    try {
      gpu.gpu.queue.copyExternalImageToTexture(
        { source: video, flipY: false },
        { texture: texture.gpu, colorSpace: "srgb", premultipliedAlpha: false },
        [video.videoWidth, video.videoHeight, 1]
      );
      return true;
    } catch {
      return false;
    }
  };

  startPlayback();

  return {
    width,
    height,
    upload(gpu, texture) {
      if (copyFrame(gpu, texture)) return;
      const blank = new Uint8Array(width * height * 4);
      gpu.gpu.queue.writeTexture(
        { texture: texture.gpu },
        blank,
        { bytesPerRow: width * 4, rowsPerImage: height },
        [width, height, 1]
      );
    },
    update(gpu, texture) {
      if (disposed || !visible) return false;
      const now = performance.now();
      const duration = video.duration;
      let restarted = false;
      if (video.currentTime !== lastObservedTime) {
        lastObservedTime = video.currentTime;
        lastProgressAt = now;
      } else if (
        !video.paused
        && !video.ended
        && Number.isFinite(duration)
        && duration > 0
        && video.currentTime >= duration - 0.05
        && lastProgressAt > 0
        && now - lastProgressAt > 200
      ) {
        try {
          video.currentTime = 0;
          lastObservedTime = 0;
          lastProgressAt = now;
        } catch {
          // Ignore seek failures on discontinued media sources.
        }
        startPlayback();
        restarted = true;
      }
      if (!restarted && (video.ended || video.paused) && !video.seeking) restartPlayback();
      return copyFrame(gpu, texture);
    },
    hasAnimationDemand() {
      // Keep the render loop alive across loop seeks and buffering; readyState can
      // briefly dip below HAVE_CURRENT_DATA while the media element restarts.
      return !disposed && !video.error;
    },
    setVisible(nextVisible) {
      if (disposed || visible === nextVisible) return;
      visible = nextVisible;
      if (!visible) {
        video.pause();
        video.muted = true;
        clearAudioUnlock();
        return;
      }
      audioBlocked = false;
      startPlayback();
    },
    setVolume(value) {
      if (disposed) return;
      desiredVolume = clampVolume(value);
      video.volume = desiredVolume;
      if (!audible || !visible || desiredVolume <= 0) {
        video.muted = true;
        clearAudioUnlock();
        return;
      }
      if (audioBlocked) {
        video.muted = true;
        installAudioUnlock();
        return;
      }
      video.muted = false;
      if (video.paused) startPlayback();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearAudioUnlock();
      video.removeEventListener("ended", handleEnded);
      disposeVideoSource(video, url);
    },
  };
}

function waitForVideoFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error("Timed out loading video")), 15_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener("loadeddata", handleLoaded);
      video.removeEventListener("error", handleError);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const handleLoaded = () => finish();
    const handleError = () => finish(new Error("Unable to decode video"));
    video.addEventListener("loadeddata", handleLoaded);
    video.addEventListener("error", handleError);
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      finish();
      return;
    }
    video.load();
  });
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

function attachVideoSource(video: HTMLVideoElement) {
  if (!document.body) return;
  video.setAttribute("aria-hidden", "true");
  video.tabIndex = -1;
  video.style.position = "fixed";
  video.style.left = "-9999px";
  video.style.top = "0";
  video.style.width = "1px";
  video.style.height = "1px";
  video.style.opacity = "0";
  video.style.pointerEvents = "none";
  document.body.appendChild(video);
}

function disposeVideoSource(video: HTMLVideoElement, url: string) {
  video.pause();
  video.removeAttribute("src");
  video.load();
  video.remove();
  URL.revokeObjectURL(url);
}
