import { isMobileVideo, mountMobileVideo } from "./MobileVideoPlayer";
import { prepareVideoThumbnail } from "../services/VideoThumbnail";
import { originalThreshold } from "../services/WxBridgeOriginal";
import { errorMessage } from "../utils";
import { Menu, Notice, Platform } from "obsidian";
import type { Component } from "obsidian";
import { inferMime, isMediaAttachment, type AttachmentService } from "../services/AttachmentService";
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
      this.renderAttachment(grid, attachment, undefined, false, { siblings: attachments });
    }
  }

  public renderAttachment(container: HTMLElement, attachment: MemoAttachment, coverUrl?: string, inlineVideo = false, options: { siblings?: MemoAttachment[]; onResetVideo?: () => void } = {}): void {
    if (!attachment.mime || attachment.mime === "application/octet-stream") attachment = { ...attachment, mime: inferMime(attachment.name) };
    const isMedia = isMediaAttachment(attachment.name, attachment.mime);
    const item = container.createDiv({
      cls: `obsidian-memos-attachment${isMedia ? " is-media" : ""}`,
      attr: { role: "button", tabindex: "0", ...(attachment.mime.startsWith("video/") ? {} : { title: attachment.name }) },
    });
    const url = this.attachmentService.getResourceUrl(attachment);
    const inline = inlineVideo || isMobileVideo(attachment.name, attachment.mime);
    let player: HTMLVideoElement | undefined;
    if (inline && url) {
      player = mountMobileVideo(item, url, coverUrl ?? attachment.poster);
    } else if (coverUrl) {
      item.createEl("img", { cls: "obsidian-memos-video-cover", attr: { src: coverUrl, alt: "视频封面" } });
      item.createDiv({ cls: "obsidian-memos-attachment__caption", text: "▶ 播放原视频" });
    } else if (attachment.mime.startsWith("image/") && url) {
      item.createEl("img", { cls: "obsidian-memos-attachment__image", attr: { src: url, alt: attachment.name } });
    } else if (attachment.mime.startsWith("video/") && url) {
      const video = item.createEl("video", {
        cls: "obsidian-memos-attachment__media",
        attr: { src: url, ...(attachment.poster ? { poster: attachment.poster } : {}), preload: attachment.poster ? "metadata" : "auto", muted: "true", playsinline: "true" },
      });
      if (!attachment.poster && this.enableVideoThumbnails) prepareVideoThumbnail(video);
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
        player ??= mountMobileVideo(item, src);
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
      else void this.attachmentService.openAttachment(attachment, options.siblings);
    });
    const resetOriginal = async (): Promise<void> => {
      player?.pause();
      player?.removeAttribute("src");
      player?.load();
      try {
        await this.attachmentService.clearOriginalVideo(attachment);
        new Notice("已清除视频缓存");
      } catch (error) {
        new Notice("清除缓存失败：" + errorMessage(error));
      }
      const replacement = container.createDiv();
      this.renderAttachment(replacement, attachment, coverUrl, inlineVideo, options);
      item.replaceWith(...Array.from(replacement.childNodes));
      replacement.remove();
    };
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
        onResetVideo: options.onResetVideo ?? (attachment.original && attachment.mime.startsWith("video/") && !ring ? () => void resetOriginal() : undefined),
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
    if ((isMedia || (attachment.size ?? 0) > originalThreshold) && (Platform.isMobile || this.enableVideoThumbnails)) {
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
  onResetVideo?: () => void;
  onOriginal?: () => void;
}

export function openAttachmentContextMenu(event: MouseEvent, actions: AttachmentMenuActions): void {
  const menu = new Menu();
  const reset = actions.onResetVideo;
  if (reset) menu.addItem(entry => entry.setTitle("恢复为待接收").setIcon("rotate-ccw").onClick(reset));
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



export function formatFileSize(size: number | undefined): string {
  if (size === undefined) return "文件";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
