import { Platform } from "obsidian";
import { inferMime } from "../services/AttachmentService";

export function isMobileVideo(name: string, mime: string): boolean {
  if (!Platform.isMobileApp) return false;
  const type = mime.toLowerCase();
  return (type && type !== "application/octet-stream" ? type : inferMime(name)).startsWith("video/");
}

export function mountMobileVideo(item: HTMLElement, src: string, name: string): HTMLVideoElement {
  item.empty();
  item.removeAttribute("role");
  item.removeAttribute("tabindex");
  item.addClass("obsidian-memos-mobile-video");
  return item.createEl("video", {
    attr: { src, controls: "", playsinline: "", preload: "metadata", "aria-label": name },
  });
}
