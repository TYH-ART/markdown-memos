import { isMobileVideo, mountMobileVideo } from "./MobileVideoPlayer";
import { originalThreshold } from "../services/WxBridgeOriginal";
import { errorMessage } from "../utils";
import { Menu, Notice, Platform } from "obsidian";
import type { Component } from "obsidian";
import { isMediaAttachment, type AttachmentService } from "../services/AttachmentService";
import type { MemoAttachment } from "../types";

export class MemoAttachmentList {
  public constructor(
    private readonly owner: Component,
    private readonly attachmentService: AttachmentService,
    private readonly onRemove: (attachment: MemoAttachment) => Promise<void>,
    private readonly enableVideoThumbnails = false,
  ) {}

  public render(container: HTMLElement, attachments: MemoAttachment[]): void {
    if (attachments.length === 0) {
      return;
    }
    const section = container.createDiv({ cls: "obsidian-memos-attachments" });
    const grid = section.createDiv({ cls: "obsidian-memos-attachments__grid" });
    for (const attachment of attachments) {
      this.renderAttachment(grid, attachment);
    }
  }

  public renderAttachment(container: HTMLElement, attachment: MemoAttachment, coverUrl?: string): void {
    const isMedia = isMediaAttachment(attachment.name, attachment.mime);
    const item = container.createDiv({
      cls: `obsidian-memos-attachment${isMedia ? " is-media" : ""}`,
      attr: { role: "button", tabindex: "0", title: attachment.name },
    });
    const url = this.attachmentService.getResourceUrl(attachment);
    const inline = isMobileVideo(attachment.name, attachment.mime);
    let player: HTMLVideoElement | undefined;
    if (inline && url) {
      player = mountMobileVideo(item, url, attachment.name);
    } else if (coverUrl) {
      item.createEl("img", { cls: "obsidian-memos-video-cover", attr: { src: coverUrl, alt: "视频封面" } });
      item.createDiv({ cls: "obsidian-memos-attachment__caption", text: "▶ 播放原视频" });
    } else if (attachment.mime.startsWith("image/") && url) {
      item.createEl("img", { cls: "obsidian-memos-attachment__image", attr: { src: url, alt: attachment.name } });
    } else if (attachment.mime.startsWith("video/") && url) {
      const video = item.createEl("video", {
        cls: "obsidian-memos-attachment__media",
        attr: { src: url, preload: "auto", muted: "true", playsinline: "true" },
      });
      if (this.enableVideoThumbnails) prepareVideoThumbnail(video);
    } else {
      const fileCard = item.createDiv({ cls: "obsidian-memos-attachment__file" });
      fileCard.createSpan({ cls: "obsidian-memos-attachment__file-icon", text: attachment.mime.startsWith("audio/") ? "🎵" : "📄" });
      const text = fileCard.createSpan({ cls: "obsidian-memos-attachment__file-text" });
      text.createSpan({ cls: "obsidian-memos-attachment__name", text: attachment.name });
      text.createSpan({ cls: "obsidian-memos-attachment__size", text: formatFileSize(attachment.size) });
    }
    if (isMedia && url && !player) {
      item.createDiv({ cls: "obsidian-memos-attachment__caption", text: attachment.name });
    }
    let ring: HTMLElement | undefined;
    const progress = (percent: number): void => {
      if (percent < 0) {
        ring?.remove();
        ring = undefined;
        return;
      }
      ring ??= item.createSpan({ cls: "obsidian-memos-original-progress", attr: { role: "progressbar", "aria-label": "原文件接收进度", "aria-valuemin": "0", "aria-valuemax": "100" } });
      ring.style.setProperty("--received", `${percent}%`);
      ring.setAttr("aria-valuenow", String(percent));
      ring.setText(`${percent}%`);
    };
    if (attachment.original) this.attachmentService.originals.observe(attachment.path, progress);
    const showVideo = async (receive: boolean): Promise<void> => {
      try {
        const src = await this.attachmentService.mobileVideoUrl(attachment, receive, progress);
        if (!src) return;
        player ??= mountMobileVideo(item, src, attachment.name);
        if (receive) await player.play().catch(() => undefined);
      } catch (error) {
        if (receive) new Notice(`接收失败：${errorMessage(error)}`);
      }
    };
    if (inline && attachment.original) void showVideo(false);
    const openOriginal = (): void => {
      if (ring) return;
      if (player) void player.play().catch(() => undefined);
      else if (inline && attachment.original) void showVideo(true);
      else void this.attachmentService.openOriginal(attachment, progress);
    };
    this.owner.registerDomEvent(item, "keydown", (event: KeyboardEvent) => {
      if (inline && event.target !== item) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      item.click();
    });
    let held = false;
    this.owner.registerDomEvent(item, "click", (event: MouseEvent) => {
      event.stopPropagation();
      if (held) { held = false; return; }
      if (player) return;
      if (attachment.original) openOriginal();
      else void this.attachmentService.openAttachment(attachment);
    });
    const showMenu = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      const isMobile = Boolean(Platform?.isMobile) || this.enableVideoThumbnails;
      openAttachmentContextMenu(event, {
        isMobile,
        isMedia,
        onSaveToGallery: () => void this.attachmentService.saveAttachmentToGallery(attachment),
        onShare: () => void this.attachmentService.shareAttachment(attachment),
        onDownload: () => void this.attachmentService.downloadAttachment(attachment),
        onRemove: () => void this.onRemove(attachment),
        onOriginal: (attachment.size ?? 0) > originalThreshold ? openOriginal : undefined,
      });
    };
    let timer: number | undefined;
    const cancelHold = (): void => { window.clearTimeout(timer); timer = undefined; };
    this.owner.registerDomEvent(item, "contextmenu", (event: MouseEvent) => {
      cancelHold();
      if (held) { event.preventDefault(); event.stopPropagation(); return; }
      showMenu(event);
    });
    if ((inline || (attachment.size ?? 0) > originalThreshold) && (Platform.isMobile || this.enableVideoThumbnails)) {
      let x = 0, y = 0;
      this.owner.registerDomEvent(item, "pointerdown", (event: PointerEvent) => {
        held = false;
        cancelHold();
        if (event.pointerType !== "touch" || !event.isPrimary) return;
        x = event.clientX;
        y = event.clientY;
        timer = window.setTimeout(() => { held = true; showMenu(event); }, 550);
      });
      this.owner.registerDomEvent(item, "pointermove", (event: PointerEvent) => {
        if (Math.hypot(x - event.clientX, y - event.clientY) > 10) cancelHold();
      });
      this.owner.registerDomEvent(item, "pointerup", cancelHold);
      this.owner.registerDomEvent(item, "pointercancel", cancelHold);
      this.owner.register(cancelHold);
    }
  }
}

export interface AttachmentMenuActions {
  isMobile: boolean;
  isMedia: boolean;
  onSaveToGallery: () => void;
  onShare: () => void;
  onDownload: () => void;
  onRemove: () => void;
  onOriginal?: () => void;
}

export function openAttachmentContextMenu(event: MouseEvent, actions: AttachmentMenuActions): void {
  const menu = new Menu();
  if (actions.isMobile) {
    if (actions.isMedia) {
      menu.addItem((entry) => entry.setTitle("保存到相册").setIcon("image-down").onClick(actions.onSaveToGallery));
    }
    menu.addItem((entry) => entry.setTitle("转发").setIcon("share-2").onClick(actions.onShare));
    menu.addItem((entry) => entry.setTitle("下载").setIcon("download").onClick(actions.onDownload));
    menu.addItem((entry) => entry.setTitle("删除").setIcon("trash-2").onClick(actions.onRemove));
  } else {
    menu.addItem((entry) => entry.setTitle("下载").setIcon("download").onClick(actions.onDownload));
    menu.addItem((entry) => entry.setTitle("删除").setIcon("trash-2").onClick(actions.onRemove));
  }
  const original = actions.onOriginal;
  if (original) menu.addItem(entry => entry.setTitle("原文件").setIcon("file").onClick(original));
  menu.showAtMouseEvent(event);
}

export function prepareVideoThumbnail(video: HTMLVideoElement): void {
  const capture = (): void => {
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
    const canvas = createEl("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      video.poster = canvas.toDataURL("image/jpeg", 0.82);
    } catch {
      // Some embedded media sources disallow canvas export; the video remains usable.
    }
  };
  video.addEventListener("loadeddata", () => {
    if (video.duration > 0) {
      video.currentTime = Math.min(0.1, video.duration / 2);
    } else {
      capture();
    }
  }, { once: true });
  video.addEventListener("seeked", capture, { once: true });
}

function formatFileSize(size: number | undefined): string {
  if (size === undefined) return "文件";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
