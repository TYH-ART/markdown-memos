export function prepareVideoThumbnail(video: HTMLVideoElement, ready?: (poster: string) => void): void {
  const capture = (): void => {
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
    const canvas = video.ownerDocument.createElement("canvas");
    const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return;
    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      video.poster = canvas.toDataURL("image/jpeg", 0.78);
      if (!video.seeking) ready?.(video.poster);
    } catch {
      // Some embedded media sources disallow canvas export; the video remains usable.
    }
  };
  video.addEventListener("loadedmetadata", () => {
    if (video.paused && !video.currentTime && Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Math.min(0.1, video.duration / 2);
    } else {
      capture();
    }
  }, { once: true });
  video.addEventListener("loadeddata", capture, { once: true });
  video.addEventListener("seeked", capture, { once: true });
}

// Decode the original upload once so devices that cannot draw a frame before playback
// can still display the same JPEG cover from the note.
export async function uploadVideoPoster(file: File, mime: string): Promise<string | undefined> {
  if (!mime.startsWith("video/") || typeof document === "undefined") return;
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  let timeout: number | undefined;
  try {
    return await new Promise<string | undefined>(resolve => {
      timeout = window.setTimeout(() => resolve(undefined), 3500);
      video.addEventListener("error", () => resolve(undefined), { once: true });
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      prepareVideoThumbnail(video, resolve);
      video.src = url;
    });
  } finally {
    window.clearTimeout(timeout);
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
