import { Menu, Platform } from "obsidian";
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

  private renderAttachment(container: HTMLElement, attachment: MemoAttachment): void {
    const isMedia = isMediaAttachment(attachment.name, attachment.mime);
    const item = container.createDiv({
      cls: `obsidian-memos-attachment${isMedia ? " is-media" : ""}`,
      attr: { role: "button", tabindex: "0", title: attachment.name },
    });
    const url = this.attachmentService.getResourceUrl(attachment);
    if (attachment.mime.startsWith("image/") && url) {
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
    if (isMedia) {
      item.createDiv({ cls: "obsidian-memos-attachment__caption", text: attachment.name });
    }
    this.owner.registerDomEvent(item, "click", (event: MouseEvent) => {
      event.stopPropagation();
      void this.attachmentService.openAttachment(attachment);
    });
    this.owner.registerDomEvent(item, "contextmenu", (event: MouseEvent) => {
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
      });
    });
  }
}

export interface AttachmentMenuActions {
  isMobile: boolean;
  isMedia: boolean;
  onSaveToGallery: () => void;
  onShare: () => void;
  onDownload: () => void;
  onRemove: () => void;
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
