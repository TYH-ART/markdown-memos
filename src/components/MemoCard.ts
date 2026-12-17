import { localVideoKey, videoDownloads } from "../services/LocalVideoStorage";
import { bridgeVideos, pendingVideoBytes, requestBridgeVideo, withoutBridgeEmbed, type BridgeVideo } from "../services/WxBridgeVideo";
import { inferMime } from "../services/AttachmentService";
import { mobileVideoNote } from "./MobileVideoNote";
import { App, Component, Platform, MarkdownRenderChild, MarkdownRenderer, Notice, setIcon } from "obsidian";
import type { AttachmentService } from "../services/AttachmentService";
import type { MemoRepository } from "../services/MemoRepository";
import type { MemoAttachment, MemoRecord } from "../types";
import { errorMessage, joinMemoContent, splitMemoContent } from "../utils";
import { bindMobileSelection } from "./MobileSelection";
import { formatFileSize, MemoAttachmentList } from "./MemoAttachmentList";
import { openReadingCopyMenu, openTextEditingMenu } from "./TextEditingMenu";
import { bindTitleToBody } from "./TitleBodyInput";
import { bindMobileDoubleTap } from "./MobileDoubleTap";
import { preserveEditPosition, resizeEditor } from "./EditorSizing";

export interface MemoCardOptions {
  onChanged: () => Promise<void>;
  onMove?: (event: MouseEvent) => void;
  attachmentService: AttachmentService;
  onEditingChange?: (editing: boolean) => void;
  getPopularTags?: () => string[];
  isMobileLayout?: () => boolean;
  trashMode?: boolean;
  notebookName?: string;
}

export class MemoCard {
  private readonly article: HTMLElement;
  private readonly display: HTMLElement;
  private stopSelection?: () => void;
  private markdownChild?: MarkdownRenderChild;
  private editSaveTimer?: number;
  private editDraft?: string;
  private editSaveQueue: Promise<void> = Promise.resolve();
  private editorTitleInput?: HTMLInputElement | HTMLTextAreaElement;
  private editorTextarea?: HTMLTextAreaElement;
  private editorTagTarget?: HTMLInputElement | HTMLTextAreaElement;
  private lastPersistedContent?: string;
  private finishingEdit = false;
  private deleteArmed = false;
  private readonly deleteButton: HTMLButtonElement;

  public constructor(
    private readonly app: App,
    private readonly owner: Component,
    container: HTMLElement,
    private readonly repository: MemoRepository,
    private readonly memo: MemoRecord,
    private readonly options: MemoCardOptions,
  ) {
    const isTitleless = !splitMemoContent(memo.content).title.trim();
    this.article = container.createEl("article", {
      cls: `obsidian-memos-card${memo.type === "task" ? " is-task" : ""}${memo.completed ? " is-completed" : ""}${isTitleless ? " is-titleless" : ""}`,
    });
    const header = this.article.createDiv({ cls: "obsidian-memos-card__header" });
    const metadata = header.createDiv({ cls: "obsidian-memos-card__metadata" });
    if (memo.type === "task") {
      const taskButton = metadata.createEl("button", {
        cls: `obsidian-memos-task-toggle${memo.completed ? " is-completed" : ""}`,
        text: memo.completed ? "✓" : "○",
        attr: { type: "button", "aria-label": memo.completed ? "恢复为未完成" : "标记为已完成" },
      });
      owner.registerDomEvent(taskButton, "click", () => void this.toggleCompleted());
    }
    const time = metadata.createEl("time", {
      cls: "obsidian-memos-card__time",
      text: formatMemoTime(memo.created),
      attr: { datetime: memo.created.toISOString() },
    });
    time.setAttr("title", `创建：${memo.created.toLocaleString()}\n修改：${memo.modified.toLocaleString()}`);
    if (options.notebookName) {
      metadata.createSpan({
        cls: "obsidian-memos-card__notebook",
        text: options.notebookName,
        attr: { title: `所属备忘录：${options.notebookName}` },
      });
    }
    const actions = header.createDiv({ cls: "obsidian-memos-card__toolbar" });
    const moveButton = createIconButton(actions, "folder-input", "移动到其他备忘录");
    moveButton.toggleClass("is-hidden", options.trashMode === true || !options.onMove);
    owner.registerDomEvent(moveButton, "click", (event: MouseEvent) => {
      event.stopPropagation();
      void this.openMoveMenu(event);
    });
    const pinButton = actions.createEl("button", { cls: "clickable-icon", attr: { type: "button" } });
    setIcon(pinButton, "pin");
    pinButton.toggleClass("is-pinned", memo.pinned);
    pinButton.setAttr("aria-pressed", String(memo.pinned));
    const deleteButton = createIconButton(actions, "trash-2", "删除 Memo");
    this.deleteButton = deleteButton;
    deleteButton.toggleClass("is-hidden", options.trashMode === true);
    const readingCloseButton = createIconButton(actions, "x", "退出阅读模式");
    readingCloseButton.addClass("obsidian-memos-card__reading-close");
    owner.registerDomEvent(pinButton, "click", () => void this.togglePinned());
    owner.registerDomEvent(deleteButton, "click", (event: MouseEvent) => {
      event.stopPropagation();
      void this.handleDeleteClick();
    });
    owner.registerDomEvent(this.article.ownerDocument, "pointerdown", (event: PointerEvent) => {
      if (!this.deleteArmed) return;
      const target = event.target instanceof Node ? event.target : null;
      if (!target || !this.deleteButton.contains(target)) this.clearDeleteArmed();
    });
    owner.registerDomEvent(readingCloseButton, "click", () => this.exitReadingMode());
    owner.registerDomEvent(this.article, "contextmenu", (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        openTextEditingMenu(target, event, target === this.editorTitleInput ? this.editorTextarea : undefined);
        return;
      }
      if (openReadingCopyMenu(this.display, event, this.options.isMobileLayout?.() ? undefined : this.memo.content)) return;
      event.stopPropagation();
    });
    owner.registerDomEvent(this.article, "click", (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("a, button, select, input, textarea")) return;
      if (this.article.hasClass("is-editing") && event.detail === 1) {
        event.preventDefault();
        const title = this.editorTitleInput?.value ?? "";
        const body = this.editorTextarea?.value ?? "";
        void this.finishEditing(joinMemoContent(title, body));
        return;
      }
      if (event.detail === 2 && !this.options.isMobileLayout?.()) {
        event.preventDefault();
        if (this.article.hasClass("is-editing")) {
          const title = this.editorTitleInput?.value ?? "";
          const body = this.editorTextarea?.value ?? "";
          void this.finishEditing(joinMemoContent(title, body));
        } else {
          void this.startEditing(undefined, Boolean(target?.closest(".obsidian-memos-card__title")), event);
        }
      }
    });
    owner.registerDomEvent(this.article, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.article.hasClass("is-reading-mode")) {
        event.preventDefault();
        this.exitReadingMode();
      }
    });
    this.article.tabIndex = -1;

    this.display = this.article.createDiv({ cls: "obsidian-memos-card__display" });
    if (this.options.isMobileLayout?.()) {
      bindMobileDoubleTap(this.article, target =>
        !this.article.hasClass("is-editing") && !this.display.hasClass("has-mobile-selection") &&
        target instanceof Element && !target.closest("a, button, input, textarea, select, [role=button], .obsidian-memos-attachments"),
        event => void this.startEditing(undefined, event.target instanceof Element && !!event.target.closest(".obsidian-memos-card__title"), event));
    }
  }

  public async render(): Promise<void> {
    await this.renderDisplay();
  }

  public get path(): string {
    return this.memo.file.path;
  }

  private imageState?: string;

  private windowsImageState(): string | undefined {
    if (!Platform?.isWin) return undefined;
    // Sync can create the memo before its photos. Snapshot values because TFile is mutable.
    return JSON.stringify(this.memo.attachments
      .filter(a => !a.original && (a.mime.startsWith("image/") || inferMime(a.name).startsWith("image/")))
      .map(a => {
        const file = this.app.vault.getFileByPath(a.path);
        return file && [file.path, file.stat.size, file.stat.mtime];
      }));
  }

  public canReuse(memo: MemoRecord, notebookName?: string): boolean {
    if (this.article.hasClass("is-editing") || this.memo.file !== memo.file ||
        this.options.notebookName !== notebookName || this.memo.content !== memo.content) return false;
    // TFile is mutable and links back to the vault. Compare only memo data.
    const snapshot = (record: MemoRecord) => JSON.stringify({ ...record, file: undefined, content: undefined });
    try {
      return snapshot(this.memo) === snapshot(memo) && (!Platform?.isWin || this.imageState === this.windowsImageState());
    } catch {
      return false;
    }
  }

  public expand(): void {
    this.enterReadingMode();
    void this.startEditing();
  }

  public destroy(): void {
    this.stopSelection?.();
    if (this.editSaveTimer !== undefined) window.clearTimeout(this.editSaveTimer);
    this.options.onEditingChange?.(false);
    this.unloadMarkdownChild();
  }


  private async renderDisplay(): Promise<void> {
    this.imageState = this.windowsImageState();
    this.stopSelection?.();
    if (this.options.isMobileLayout?.()) this.stopSelection = bindMobileSelection(this.display);
    this.unloadMarkdownChild();
    this.display.empty();
    this.article.removeClass("is-editing");

    const mobile = Platform.isMobileApp ? mobileVideoNote(this.memo) : undefined;
    const bridge = bridgeVideos(this.memo.frontmatter);
    const parts = mobile ?? splitMemoContent(this.memo.content);
    for (const video of bridge) parts.body = withoutBridgeEmbed(parts.body, video).trim();
    if (parts.title) {
      const title = this.display.createEl("h2", { cls: "obsidian-memos-card__title" });
      this.renderTextWithTags(title, parts.title);
    }
    const content = this.display.createDiv({ cls: "obsidian-memos-card__content markdown-rendered" });
    const list = new MemoAttachmentList(this.owner, this.options.attachmentService, (attachment) => this.removeAttachment(attachment), this.options.isMobileLayout?.() === true);
    const videos = this.memo.attachments.filter((attachment): attachment is MemoAttachment & Required<Pick<MemoAttachment, "original">> =>
      Boolean(attachment.original && attachment.mime.startsWith("video/")));
    const byUrl = new Map(videos.map(a => [a.original.url, a]));
    const previewUrls = new Set(videos.map(a => a.original.url.replace(/\/files\/([a-f0-9]{32})$/, "/preview/$1")));
    let inlineVideo: MemoAttachment | undefined;
    if (!parts.body) {
      if (!parts.title) {
        content.createEl("p", { cls: "obsidian-memos-card__empty-content", text: "（空 Memo）" });
      }
    } else {
      this.markdownChild = new MarkdownRenderChild(content);
      this.owner.addChild(this.markdownChild);
      try {
        let body = parts.body;
        const covers = Array.from(body.matchAll(/^!\[视频封面\]\(<([^<>\n]+)>\)\s*$/gm));
        const singleVideo = videos.length === 1 ? videos[0] : undefined;
        const cover = covers.length === 1 && singleVideo ? covers[0] : undefined;
        const file = cover && this.app.metadataCache.getFirstLinkpathDest(cover[1], this.memo.file.path);
        if (cover && file && singleVideo?.original) {
          body = body.replace(cover[0].trimEnd(), () => `[播放原视频](<${singleVideo.original.url}>)`);
        }
        await MarkdownRenderer.render(this.app, body, content, this.memo.file.path, this.markdownChild);
        for (const link of Array.from(content.querySelectorAll("a.external-link, a[href^='http:' i], a[href^='https:' i], a[href^='//'], a[href^='mailto:' i]"))) {
          const href = link.getAttribute("href") ?? "";
          const video = byUrl.get(href);
          if (video && link.textContent === "播放原视频" && file && !inlineVideo) {
            const host = content.createDiv({ cls: "obsidian-memos-attachments" });
            const paragraph = link.parentElement;
            if (paragraph?.tagName === "P" && paragraph.childNodes.length === 1) paragraph.replaceWith(host);
            else link.replaceWith(host);
            list.renderAttachment(host, video, this.app.vault.getResourcePath(file));
            inlineVideo = video;
          } else if (video && link.textContent === "下载原视频") {
            link.classList.add("obsidian-memos-video-link");
            this.markdownChild.registerDomEvent(link as HTMLElement, "click", event => {
              event.preventDefault();
              event.stopPropagation();
              void this.options.attachmentService.downloadAttachment(video);
            });
          } else if (previewUrls.has(href) && link.textContent === "播放压缩版") {
            link.classList.add("obsidian-memos-video-link");
          } else {
            link.replaceWith(...Array.from(link.childNodes));
          }
        }
        this.highlightInlineTags(content);
      } catch (error) {
        console.warn(`[MemoLeaf] Markdown 渲染失败：${this.memo.file.path}`, error);
        content.empty();
        content.createEl("pre", { text: parts.body });
      }
    }

    if (mobile && videos.length === 1) {
      const cover = mobile.cover && this.app.metadataCache.getFirstLinkpathDest(mobile.cover, this.memo.file.path);
      const poster = cover ? this.app.vault.getResourcePath(cover) : mobile.poster;
      if (poster) {
        list.renderAttachment(this.display.createDiv({ cls: "obsidian-memos-attachments" }), videos[0], poster);
        inlineVideo = videos[0];
      }
    }
    if (bridge.length) {
      const section = this.display.createDiv({ cls: "obsidian-memos-attachments" });
      this.display.insertBefore(section, content);
      for (const video of bridge) {
        const host = section.createDiv();
        await this.renderBridgeVideo(host, list, video);
      }
    }
    list.render(this.display, this.memo.attachments.filter(a => a !== inlineVideo && !bridge.some(v => v.path === a.path)));
  }

  private async renderBridgeVideo(host: HTMLElement, list: MemoAttachmentList, video: BridgeVideo): Promise<void> {
    const service = this.options.attachmentService;
    const adapter = this.app.vault.adapter;
    const key = "markdown-memos-video-" + video.token;
    const state: unknown = this.app.loadLocalStorage?.(key);
    const folder = this.memo.file.parent?.path ?? this.repository.folder;
    const offloaded = video.path && this.app.loadLocalStorage?.(localVideoKey(video)) === video.path;
    const reset = async (): Promise<void> => {
      const checking = new Notice("正在核对云端副本…", 0);
      const player = host.querySelector("video");
      player?.pause();
      player?.removeAttribute("src");
      player?.load();
      try {
        const bytes = await service.localVideos.reset(video, [folder + "/_attachments", service.folder]);
        this.app.saveLocalStorage(key, "paused");
        new Notice("已恢复为待接收，" + (typeof bytes === "number" ? "本机释放 " + formatFileSize(bytes) : bytes));
      } catch (error) {
        this.app.saveLocalStorage(key, "paused");
        new Notice("已恢复为待接收，清理未完成：" + errorMessage(error));
      } finally { checking.hide(); }
      host.empty();
      await this.renderBridgeVideo(host, list, video);
    };
    const showPlayer = (local: string): void => {
      if (this.app.loadLocalStorage?.(key) === "requested") this.app.saveLocalStorage(key, null);
      host.empty();
      const stored = this.memo.attachments.find(a => a.path === video.path);
      const name = video.path.split("/").pop() ?? "视频";
      const attachment = stored ?? { path: video.path, name, mime: inferMime(name), managed: true, size: video.size };
      list.renderAttachment(host, { ...attachment, localPath: local }, video.poster, true, { onResetVideo: () => void reset() });
      if (host.isConnected && service.consumePlaybackRequest(video.token)) void host.querySelector("video")?.play().catch(() => undefined);
    };
    const button = host.createEl("button", { cls: "obsidian-memos-receive-video", attr: { type: "button", "aria-label": "接收视频" } });
    const w = video.width ?? 320, h = video.height ?? 180;
    const scale = Math.min(320 / w, 240 / h);
    button.style.width = Math.max(1, Math.round(w * scale)) + "px";
    button.style.aspectRatio = w + "/" + h;
    if (video.poster) button.createEl("img", { attr: { src: video.poster, alt: "" } });
    const icon = button.createSpan({ cls: "obsidian-memos-receive-icon", text: "↓" });
    if (video.duration) button.createSpan({ cls: "obsidian-memos-video-duration",
      text: Math.floor(video.duration / 60) + ":" + String(video.duration % 60).padStart(2, "0") });
    let status: HTMLElement | undefined;
    let total = video.size;
    let requestedAt = Date.now();
    const showProgress = (value: number, bytes: number): void => {
      icon.addClass("is-receiving");
      icon.style.setProperty("--received", value + "%");
      const percent = value === 0 && bytes ? "<1%" : value + "%";
      icon.setText(total ? percent : bytes ? "↓" : "0 B");
      status ??= button.createSpan({ cls: "obsidian-memos-receive-status" });
      const elapsed = Math.max(0, Math.floor((Date.now() - requestedAt) / 1000));
      const waiting = (video.path ? "等待传输 " : "等待桥接端发送 ") + elapsed + " 秒" + (elapsed >= 60 ? "，点击重试" : "");
      const amount = "已接收 " + formatFileSize(bytes) + (total ? " / " + formatFileSize(total) : "");
      status.setText(amount + (!bytes ? " · " + waiting : total === bytes ? " · 正在校验" : ""));
    };
    let polling = false;
    let failures = 0;
    const checkProgress = async (): Promise<void> => {
      if (!host.contains(button)) return;
      polling = true;
      try {
        const folders = new Set([folder + "/_attachments", service.folder].filter(Boolean));
        const active = await videoDownloads(this.app, video, [...folders]);
        total = video.size ?? active.total;
        if (video.path) {
          const local = await service.bridgeFiles.localPath(adapter, { ...video, size: total }, showProgress, active.bytes);
          if (!host.contains(button)) return;
          if (local) { showPlayer(local); return; }
          if (!total) showProgress(0, active.bytes.get(video.path) ?? 0);
        } else {
          let bytes = 0;
          for (const directory of folders) {
            if (directory) bytes = Math.max(bytes, await pendingVideoBytes(adapter, directory, video.token, active.bytes));
          }
          const percent = total ? Math.min(99, Math.floor(bytes * 100 / total)) : 0;
          showProgress(percent, bytes);
        }
        failures = 0;
      } catch (error) {
        // Files can move during a sync scan. Retry briefly without flooding notices.
        if (++failures >= 3) {
          polling = false;
          status ??= button.createSpan({ cls: "obsidian-memos-receive-status" });
          status.setText("接收中断，点击重试");
          new Notice(errorMessage(error));
          return;
        }
      }
      if (host.isConnected && host.contains(button)) window.setTimeout(() => {
        if (host.isConnected) void checkProgress();
      }, 1000);
    };
    button.addEventListener("click", event => {
      event.stopPropagation();
      requestedAt = Date.now();
      button.disabled = true;
      service.requestPlayback(video.token);
      const receive = async (): Promise<void> => {
        if (offloaded) {
          showProgress(0, 0);
          const local = await service.localVideos.restore(video, showProgress);
          this.app.saveLocalStorage(key, null);
          if (host.contains(button)) showPlayer(local);
          return;
        }
        if (!video.path) await requestBridgeVideo(adapter, folder, video.token);
        this.app.saveLocalStorage?.(key, "requested");
        failures = 0;
        if (!polling) await checkProgress();
        if (video.path && host.contains(button)) await requestBridgeVideo(adapter, folder, video.token);
      };
      void receive().catch(error => {
        status?.setText("接收失败，点击重试");
        new Notice("接收请求失败：" + errorMessage(error));
      })
        .finally(() => { button.disabled = false; });
    });
    if (offloaded) {
      if (state === "paused") return;
      const local = await service.bridgeFiles.localPath(adapter, video);
      if (local) showPlayer(local);
      return;
    }
    if (state === "paused") return;
    if (video.path) await checkProgress();
    else {
      const request = await adapter.stat(folder + "/_wxbridge_requests/" + video.token + ".md");
      if (request?.mtime) requestedAt = request.mtime;
      if (state === "requested" || request) await checkProgress();
    }
  }

  private async startEditing(tagToInsert?: string, editTitle = false, event?: MouseEvent): Promise<void> {
    if (this.article.hasClass("is-editing")) {
      if (tagToInsert) this.insertTagIntoEditor(tagToInsert);
      return;
    }
    const parts = splitMemoContent(this.memo.content);
    const focusEditor = preserveEditPosition(this.article, editTitle ? parts.title : parts.body, event);
    this.unloadMarkdownChild();
    this.display.empty();
    this.stopSelection?.();
    this.article.addClass("is-editing");
    this.options.onEditingChange?.(true);
    this.lastPersistedContent = this.memo.content;

    const editor = this.display.createDiv({ cls: "obsidian-memos-card__editor-shell" });
    const titleField = editor.createDiv({ cls: "obsidian-memos-card__editor-field is-title" });
    const titleMirror = titleField.createDiv({ cls: "obsidian-memos-card__editor-mirror" });
    const titleInput = titleField.createEl("textarea", {
      cls: "obsidian-memos-card__title-editor",
      attr: { rows: "1", "aria-label": "编辑 Memo 标题", placeholder: "标题", enterkeyhint: "next" },
    });
    titleInput.value = parts.title;
    if (tagToInsert) {
      titleInput.value += `${titleInput.value && !/\s$/.test(titleInput.value) ? " " : ""}${tagToInsert}`;
    }
    const bodyField = editor.createDiv({ cls: "obsidian-memos-card__editor-field is-body" });
    const bodyMirror = bodyField.createDiv({ cls: "obsidian-memos-card__editor-mirror" });
    const textarea = bodyField.createEl("textarea", {
      cls: "obsidian-memos-card__editor",
      attr: { rows: "1", "aria-label": "编辑 Memo 内容", placeholder: "" },
    });
    textarea.value = parts.body;
    this.renderEditorMirror(titleMirror, titleInput.value);
    this.renderEditorMirror(bodyMirror, textarea.value);
    this.editorTitleInput = titleInput;
    this.editorTextarea = textarea;
    this.editorTagTarget = titleInput;

    const updateDraft = (): void => {
      const content = joinMemoContent(titleInput.value, textarea.value);
      this.scheduleAutoSave(content);
      resizeEditor(titleInput);
      resizeEditor(textarea);
      this.renderEditorMirror(titleMirror, titleInput.value);
      this.renderEditorMirror(bodyMirror, textarea.value);
    };
    titleInput.addEventListener("input", updateDraft);
    textarea.addEventListener("input", updateDraft);
    bindTitleToBody(titleInput, textarea);
    titleInput.addEventListener("focus", () => { this.editorTagTarget = titleInput; });
    textarea.addEventListener("focus", () => { this.editorTagTarget = textarea; });
    titleInput.addEventListener("scroll", () => { titleMirror.scrollLeft = titleInput.scrollLeft; });
    textarea.addEventListener("scroll", () => {
      bodyMirror.scrollTop = textarea.scrollTop;
      bodyMirror.scrollLeft = textarea.scrollLeft;
    });
    this.display.addEventListener("focusout", () => {
      window.setTimeout(() => {
        if (editor.querySelector(".has-memo-edit-menu") || this.article.contains(this.article.ownerDocument.activeElement)) return;
        void this.finishEditing(joinMemoContent(titleInput.value, textarea.value));
      }, 0);
    });
    // Keep mobile attachments available while editing so images/files can still
    // be opened without leaving the editor. Desktop keeps its existing editor
    // layout unchanged.
    new MemoAttachmentList(this.owner, this.options.attachmentService, (attachment) => this.removeAttachment(attachment), this.options.isMobileLayout?.() === true).render(
      this.display,
      this.memo.attachments,
    );
    resizeEditor(titleInput);
    resizeEditor(textarea);
    const initialTarget = tagToInsert || editTitle ? titleInput : textarea;
    focusEditor(initialTarget);
  }

  private async openMoveMenu(event: MouseEvent): Promise<void> {
    if (this.article.hasClass("is-editing")) {
      const content = joinMemoContent(this.editorTitleInput?.value ?? "", this.editorTextarea?.value ?? "");
      this.editDraft = content;
      await this.flushAutoSave();
      if (this.lastPersistedContent !== content) return;
    }
    this.options.onMove?.(event);
  }

  private enterReadingMode(): void {
    this.article.addClass("is-reading-mode");
    this.article.focus({ preventScroll: true });
  }

  private exitReadingMode(): void {
    this.article.removeClass("is-reading-mode");
  }

  private scheduleAutoSave(content: string): void {
    this.editDraft = content;
    if (this.editSaveTimer !== undefined) window.clearTimeout(this.editSaveTimer);
    this.editSaveTimer = window.setTimeout(() => void this.flushAutoSave(), 450);
  }

  private async flushAutoSave(): Promise<void> {
    if (this.editSaveTimer !== undefined) window.clearTimeout(this.editSaveTimer);
    this.editSaveTimer = undefined;
    const draft = this.editDraft;
    this.editDraft = undefined;
    if (draft === undefined || !draft.trim() || draft === this.lastPersistedContent) return this.editSaveQueue;
    this.editSaveQueue = this.editSaveQueue.then(async () => {
      await this.repository.updateMemo(this.memo.file, draft);
      this.lastPersistedContent = draft;
    }).catch((error) => {
      console.error(`[MemoLeaf] 自动保存失败：${this.memo.file.path}`, error);
      new Notice(`自动保存失败：${errorMessage(error)}`);
    });
    return this.editSaveQueue;
  }

  private async finishEditing(content: string): Promise<void> {
    if (!this.article.hasClass("is-editing") || this.finishingEdit) return;
    this.finishingEdit = true;
    try {
      this.editDraft = content;
      await this.flushAutoSave();
      this.options.onEditingChange?.(false);
      await this.options.onChanged();
    } finally {
      this.finishingEdit = false;
    }
  }


  public async addTag(tag: string): Promise<void> {
    await this.startEditing(tag);
  }

  private insertTagIntoEditor(tag: string): void {
    const target = this.editorTagTarget ?? this.editorTitleInput ?? this.editorTextarea;
    if (!target) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    const prefix = start > 0 && !/\s/.test(target.value.charAt(start - 1)) ? " " : "";
    target.setRangeText(`${prefix}${tag}`, start, end, "end");
    target.dispatchEvent(new Event("input"));
    target.focus();
    const caret = start + prefix.length + tag.length;
    target.setSelectionRange(caret, caret);
  }

  private renderTextWithTags(container: HTMLElement, text: string): void {
    const pattern = /#([\p{L}\p{N}_/-]+)/gu;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > cursor) container.appendText(text.slice(cursor, match.index));
      container.createSpan({ cls: "obsidian-memos-inline-tag", text: match[0] });
      cursor = match.index + match[0].length;
    }
    if (cursor < text.length) container.appendText(text.slice(cursor));
  }

  private highlightInlineTags(container: HTMLElement): void {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let current: Node | null;
    while ((current = walker.nextNode())) {
      if (current.instanceOf(Text) && /#[\p{L}\p{N}_/-]+/u.test(current.data)) nodes.push(current);
    }
    for (const node of nodes) {
      const parent = node.parentElement;
      if (!parent || parent.closest("a, code, pre, .obsidian-memos-inline-tag")) continue;
      const replacement = container.createSpan();
      this.renderTextWithTags(replacement, node.data);
      node.replaceWith(...Array.from(replacement.childNodes));
    }
  }

  private renderEditorMirror(container: HTMLElement, text: string): void {
    container.empty();
    if (this.options.isMobileLayout?.()) return;
    this.renderTextWithTags(container, text || " ");
  }

  private async toggleCompleted(): Promise<void> {
    await this.runAction("更新任务失败", () => this.repository.toggleTaskCompleted(this.memo.file));
  }

  private async togglePinned(): Promise<void> {
    await this.runAction("更新置顶状态失败", () => this.repository.togglePinned(this.memo.file));
  }

  private async removeAttachment(attachment: MemoAttachment): Promise<void> {
    try {
      if (attachment.original) await this.repository.removeOriginal(this.memo.file, attachment.original);
      else await this.repository.removeAttachment(this.memo.file, attachment.path);
      if (attachment.managed && !(await this.options.attachmentService.isAttachmentReferenced(attachment.path, this.memo.file.path))) {
        await this.options.attachmentService.deleteManagedAttachment(attachment);
      }
      new Notice(attachment.managed ? "附件已移到系统废纸篓" : "已移除附件链接；原文件保留");
      await this.options.onChanged();
    } catch (error) {
      new Notice(`移除附件失败：${errorMessage(error)}`);
    }
  }


  private async handleDeleteClick(): Promise<void> {
    if (!this.deleteArmed) {
      this.deleteArmed = true;
      this.deleteButton.addClass("is-delete-armed");
      this.deleteButton.setAttr("aria-label", "再次点击移入回收站");
      this.deleteButton.setAttr("title", "再次点击移入回收站");
      return;
    }
    if (this.options.isMobileLayout?.()) {
      await this.trashImmediately();
      return;
    }
    await this.deleteImmediately();
  }

  private clearDeleteArmed(): void {
    if (!this.deleteArmed) return;
    this.deleteArmed = false;
    this.deleteButton.removeClass("is-delete-armed");
    this.deleteButton.setAttr("aria-label", "删除 Memo");
    this.deleteButton.setAttr("title", "删除");
  }


  private async trashImmediately(): Promise<void> {
    try {
      await this.repository.trashMemo(this.memo.file);
      await this.options.onChanged();
    } catch (error) {
      console.error(`[MemoLeaf] 移入回收站失败：${this.memo.file.path}`, error);
      new Notice(`移入回收站失败：${errorMessage(error)}`);
    }
  }

  private async deleteImmediately(): Promise<void> {
    try {
      await this.repository.trashMemo(this.memo.file);
      await this.options.onChanged();
    } catch (error) {
      console.error(`[MemoLeaf] 删除失败：${this.memo.file.path}`, error);
      new Notice(`删除失败：${errorMessage(error)}`);
    }
  }

  private async runAction(label: string, action: () => Promise<MemoRecord>): Promise<void> {
    try {
      await action();
      await this.options.onChanged();
    } catch (error) {
      console.error(`[MemoLeaf] ${label}`, error);
      new Notice(`${label}：${errorMessage(error)}`);
    }
  }

  private unloadMarkdownChild(): void {
    if (!this.markdownChild) return;
    this.owner.removeChild(this.markdownChild);
    this.markdownChild = undefined;
  }
}

function createIconButton(container: HTMLElement, icon: string, label: string): HTMLButtonElement {
  const button = container.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label, title: label } });
  setIcon(button, icon);
  return button;
}

function formatMemoTime(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}
