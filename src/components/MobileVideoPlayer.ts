import { prepareVideoThumbnail } from "../services/VideoThumbnail";
import { Platform } from "obsidian";
import { inferMime } from "../services/AttachmentService";

export function isMobileVideo(name: string, mime: string): boolean {
  if (!Platform.isMobileApp) return false;
  const type = mime.toLowerCase();
  return (type && type !== "application/octet-stream" ? type : inferMime(name)).startsWith("video/");
}

export function mountMobileVideo(item: HTMLElement, src: string, name: string, poster?: string): HTMLVideoElement {
  item.empty();
  item.removeAttribute("role");
  item.removeAttribute("tabindex");
  item.addClass("obsidian-memos-mobile-video");
  const player = item.createEl("video", {
    attr: { src, controls: "", playsinline: "", preload: poster ? "metadata" : "auto", ...(poster ? { poster } : {}), "aria-label": name },
  });
  if (Platform.isMobileApp) {
    const toggle = item.createEl("button", { cls: "obsidian-memos-play-toggle", attr: { type: "button", "aria-label": "播放" } });
    const update = (): void => {
      const playing = !player.paused && !player.ended;
      toggle.toggleClass("is-playing", playing);
      toggle.setAttr("aria-label", playing ? "暂停" : "播放");
    };
    player.addEventListener("play", update);
    player.addEventListener("pause", update);
    player.addEventListener("ended", update);
    toggle.addEventListener("click", event => {
      event.stopPropagation();
      if (player.paused || player.ended) void player.play().catch(() => undefined);
      else player.pause();
    });
  }
  if (!poster) prepareVideoThumbnail(player);
  return player;
}
