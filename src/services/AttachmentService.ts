import { fnsHashContent, localVideoKey } from "./LocalVideoStorage";
import { uploadVideoPoster } from "./VideoThumbnail";
import { excludeFromAndroidGallery } from "./AndroidGallery";
import { BridgeVideoFiles, bridgeVideos, type BridgeVideo } from "./WxBridgeVideo";
import { OriginalTransfers } from "./WxBridgeOriginal";
import { App, FuzzySuggestModal, Menu, Modal, normalizePath, Notice, Platform, requestUrl, setIcon, TFile, TFolder } from "obsidian";
import type { MemoAttachment, ObsidianMemosSettings } from "../types";
import { errorMessage, formatMemoBasename, normalizeMemoFolder } from "../utils";
import type { MemoRepository } from "./MemoRepository";
import { pickUploadFiles, type MobileUploadSource } from "./UploadPicker";
import { exportBinaryFile, saveMediaToGallery, shareBinaryFile } from "./FileExport";

interface FastNoteSyncSettingsLike {
  api?: string;
  vault?: string;
  apiToken?: string;
  cloudPreviewEnabled?: boolean;
}

interface AppWithPlugins extends App {
  plugins?: {
    plugins?: Record<string, { settings?: FastNoteSyncSettingsLike } | undefined>;
  };
  openWithDefaultApp?: (vaultPath: string) => Promise<void>;
}

function safeNormalizePath(path: string): string {
  const cleaned = path.replace(/\\/g, "/").replace(/^\/+/, "");
  return typeof normalizePath === "function" ? normalizePath(cleaned) : cleaned;
}

interface PreviewImage {
  url: string;
  name: string;
  onSaveToGallery?: () => void;
  onShare?: () => void;
}

export class AttachmentService {
  private playbackRequest?: { token: string; time: number };

  public requestPlayback(token: string): void {
    this.playbackRequest = { token, time: Date.now() };
  }

  public consumePlaybackRequest(token: string): boolean {
    if (this.playbackRequest?.token !== token) return false;
    const recent = Date.now() - this.playbackRequest.time < 300_000;
    this.playbackRequest = undefined;
    return recent;
  }

  public readonly bridgeFiles = new BridgeVideoFiles();
  public readonly originals = new OriginalTransfers();
  public constructor(
    private readonly app: App,
    private readonly repository: MemoRepository,
    private readonly getSettings: () => ObsidianMemosSettings,
  ) {}

  public get folder(): string {
    const configured = (this.getSettings()?.attachmentFolder ?? "").trim();
    const baseFolder = this.repository?.folder ?? "Memos";
    return configured ? normalizeMemoFolder(configured) : safeNormalizePath(`${baseFolder}/_attachments`);
  }

  public get mediaFolders(): string[] {
    return [...new Set([this.folder, this.repository.folder + "/_attachments", ".wxbridge-originals"])];
  }

  public async protectAndroidMediaFolders(): Promise<void> {
    if (!Platform.isAndroidApp) return;
    const adapter = this.app.vault.adapter;
    for (const folder of this.mediaFolders) {
      if (folder !== ".wxbridge-originals" && !await adapter.exists(folder)) await this.ensureFolder(folder);
      await excludeFromAndroidGallery(adapter, folder);
    }
  }

  public async mobileVideoUrl(attachment: MemoAttachment, receive: boolean, progress?: (p: number) => void): Promise<string | undefined> {
    const adapter = this.app.vault.adapter;
    if (receive) await this.originals.receive(adapter, attachment, progress);
    if ((await adapter.stat(attachment.path))?.size !== attachment.size) return;
    return adapter.getResourcePath(attachment.path);
  }

  public async addExternalAttachments(memoFile: TFile): Promise<number> {
    const files = await this.pickExternalAttachments();
    return this.addExternalFiles(memoFile, files);
  }

  public pickExternalAttachments(accept = "*/*", mobileSource?: MobileUploadSource): Promise<File[]> {
    return pickUploadFiles(this.app, accept, inferMime, mobileSource);
  }

  public async addExternalFiles(memoFile: TFile, files: File[]): Promise<number> {
    if (files.length === 0) {
      return 0;
    }
    await this.ensureFolder(this.folder);
    await excludeFromAndroidGallery(this.app.vault.adapter, this.folder);
    let added = 0;
    for (const file of files) {
      const path = this.uniqueAttachmentPath(file.name);
      const data = await file.arrayBuffer();
      if (data.byteLength !== file.size) throw new Error(`附件读取不完整：${file.name}`);
      const savedFile = await this.app.vault.createBinary(path, data);
      const savedData = new Uint8Array(await this.app.vault.readBinary(savedFile));
      const sourceData = new Uint8Array(data);
      if (savedData.length !== sourceData.length || !savedData.every((byte, index) => byte === sourceData[index])) {
        throw new Error(`附件保存校验失败：${file.name}，请重新上传`);
      }
      const mime = file.type && file.type !== "application/octet-stream" ? file.type : inferMime(file.name);
      const poster = await uploadVideoPoster(file, mime);
      await this.repository.addAttachment(memoFile, {
        path,
        name: file.name,
        mime,
        ...(poster ? { poster } : {}),
        size: file.size,
        managed: true,
      });
      added += 1;
    }
    return added;
  }

  public async linkVaultFile(memoFile: TFile): Promise<boolean> {
    const linkedFile = await this.pickVaultAttachment(memoFile.path);
    if (!linkedFile) {
      return false;
    }
    await this.linkChosenVaultFile(memoFile, linkedFile);
    return true;
  }

  public pickVaultAttachment(excludingPath?: string): Promise<TFile | undefined> {
    return this.chooseVaultFile("链接 Vault 文件", (file) => file.path !== excludingPath);
  }

  public async linkChosenVaultFile(memoFile: TFile, linkedFile: TFile): Promise<void> {
    await this.repository.addAttachment(memoFile, {
      path: linkedFile.path,
      name: linkedFile.name,
      mime: inferMime(linkedFile.name),
      size: linkedFile.stat.size,
      managed: false,
    });
  }

  public async chooseMarkdownFile(title: string): Promise<TFile | undefined> {
    return this.chooseVaultFile(title, (file) => file.extension.toLowerCase() === "md");
  }

  public resolveAttachmentFile(attachment: MemoAttachment): TFile | undefined {
    const rawPath = safeNormalizePath(attachment.path);
    const candidates = Array.from(new Set([rawPath, rawPath.normalize("NFC"), rawPath.normalize("NFD")]));
    for (const candidate of candidates) {
      const direct = this.app.vault.getAbstractFileByPath(candidate);
      if (direct instanceof TFile) return direct;
    }

    const linked = this.app.metadataCache?.getFirstLinkpathDest?.(rawPath, "");
    if (linked instanceof TFile) return linked;

    const allFiles = typeof this.app.vault.getFiles === "function" ? this.app.vault.getFiles() : [];
    if (allFiles.length === 0) return undefined;

    const targetPathNfcLower = rawPath.normalize("NFC").toLowerCase();
    const pathMatch = allFiles.find((file) => file.path.normalize("NFC").toLowerCase() === targetPathNfcLower);
    if (pathMatch) return pathMatch;

    const storedBasename = rawPath.split("/").pop();
    if (!storedBasename) return undefined;
    const targetNameNfcLower = storedBasename.normalize("NFC").toLowerCase();
    const folderPrefix = `${this.folder.normalize("NFC").toLowerCase()}/`;
    const inAttachmentFolder = allFiles.find((file) =>
      file.path.normalize("NFC").toLowerCase().startsWith(folderPrefix)
      && file.name.normalize("NFC").toLowerCase() === targetNameNfcLower);
    if (inAttachmentFolder) return inAttachmentFolder;

    const nameMatches = allFiles.filter((file) => file.name.normalize("NFC").toLowerCase() === targetNameNfcLower);
    return nameMatches.length === 1 ? nameMatches[0] : undefined;
  }

  private getFastNoteSyncFileUrl(vaultPath: string, requireCloudPreview = false): string | undefined {
    const plugin = (this.app as AppWithPlugins).plugins?.plugins?.["fast-note-sync"];
    const settings = plugin?.settings;
    if (!settings?.api || !settings.vault || !settings.apiToken) return undefined;
    if (requireCloudPreview && !settings.cloudPreviewEnabled) return undefined;
    const base = settings.api.replace(/\/+$/, "");
    const normalized = safeNormalizePath(vaultPath);
    const params = new URLSearchParams({
      vault: settings.vault,
      path: normalized,
      token: settings.apiToken,
      pathHash: fnsHashContent(normalized),
      client: "obsidian",
    });
    return `${base}/api/file?${params.toString()}`;
  }

  private async fetchFromFastNoteSync(attachment: MemoAttachment): Promise<ArrayBuffer | undefined> {
    if (typeof requestUrl !== "function") return undefined;
    const url = this.getFastNoteSyncFileUrl(attachment.path, false);
    if (!url) return undefined;
    try {
      const response = await requestUrl({ url, throw: false });
      if (response.status !== 200 || !response.arrayBuffer || response.arrayBuffer.byteLength === 0) return undefined;
      const contentType = (response.headers?.["content-type"] ?? response.headers?.["Content-Type"] ?? "").toLowerCase();
      const isExpectedJson = attachment.mime.toLowerCase().includes("json") || attachment.name.toLowerCase().endsWith(".json");
      if (contentType.includes("application/json") && !isExpectedJson) return undefined;
      return response.arrayBuffer;
    } catch {
      return undefined;
    }
  }

  // Read-only recovery for copies removed by versions 1.0.9–1.0.11.
  public async recoverLegacyVideo(video: BridgeVideo, progress: (percent: number, bytes: number) => void): Promise<string> {
    if (!video.path || this.app.loadLocalStorage(localVideoKey(video)) !== video.path) throw new Error("本机视频记录已变更");
    return this.bridgeFiles.restore(this.app.vault.adapter, video, async path => {
      const data = await this.fetchFromFastNoteSync({ path, name: path, mime: "application/octet-stream", managed: true });
      if (!data) throw new Error("无法下载旧版移除的视频，请检查同步权限和网络");
      return data;
    }, progress);
  }

  private async readAttachmentBinary(attachment: MemoAttachment): Promise<ArrayBuffer | undefined> {
    if (attachment.localPath) return this.app.vault.adapter.readBinary(attachment.localPath);
    if (attachment.original) {
      await this.originals.receive(this.app.vault.adapter, attachment);
      return this.app.vault.adapter.readBinary(attachment.path);
    }
    const file = this.resolveAttachmentFile(attachment);
    if (file) {
      return this.app.vault.readBinary(file);
    }

    const adapter = this.app.vault.adapter;
    if (adapter && typeof adapter.exists === "function" && typeof adapter.readBinary === "function") {
      const rawPath = safeNormalizePath(attachment.path);
      const storedBasename = rawPath.split("/").pop();
      const folderCandidate = storedBasename ? safeNormalizePath(`${this.folder}/${storedBasename}`) : undefined;
      const candidates = Array.from(new Set([
        rawPath,
        rawPath.normalize("NFC"),
        rawPath.normalize("NFD"),
        ...(folderCandidate ? [folderCandidate, folderCandidate.normalize("NFC"), folderCandidate.normalize("NFD")] : []),
      ]));
      for (const candidate of candidates) {
        if (await adapter.exists(candidate)) {
          return adapter.readBinary(candidate);
        }
      }
    }

    return this.fetchFromFastNoteSync(attachment);
  }

  public async openOriginal(attachment: MemoAttachment, progress?: (p: number) => void): Promise<void> {
    if (!attachment.original) return this.openAttachment(attachment);
    try {
      const adapter = this.app.vault.adapter;
      await this.originals.receive(adapter, attachment, progress);
      const url = adapter.getResourcePath(attachment.path);
      if (attachment.mime.startsWith("image/")) {
        this.previewImage(url, attachment.name);
      } else if (attachment.mime.startsWith("video/")) {
        const modal = new Modal(this.app);
        modal.setTitle(attachment.name);
        modal.contentEl.createEl("video", { cls: "obsidian-memos-original-video", attr: { src: url, controls: "", playsinline: "" } });
        modal.open();
      } else {
        await this.downloadAttachment(attachment);
      }
    } catch (error) {
      new Notice(`接收失败：${errorMessage(error)}`);
    }
  }

  public async openAttachment(attachment: MemoAttachment, siblings: MemoAttachment[] = [attachment]): Promise<void> {
    if (attachment.original) return this.openOriginal(attachment);
    const file = this.resolveAttachmentFile(attachment);
    const isImage = attachment.mime.startsWith("image/") || inferMime(file?.name ?? attachment.name).startsWith("image/");
    if (isImage) {
      const images: PreviewImage[] = [];
      let index = -1;
      for (const item of siblings) {
        const current = item.path === attachment.path;
        if (item.original || (!current && !item.mime.startsWith("image/") && !inferMime(item.name).startsWith("image/"))) continue;
        const local = current ? file : this.resolveAttachmentFile(item);
        const url = local ? this.app.vault.getResourcePath(local) : this.getFastNoteSyncFileUrl(item.path, false);
        if (!url) continue;
        if (current && index < 0) index = images.length;
        images.push({
          url, name: item.name,
          onSaveToGallery: () => void this.saveAttachmentToGallery(item),
          onShare: () => void this.shareAttachment(item),
        });
      }
      if (index >= 0) {
        this.showImages(images, index);
        return;
      }
    }
    if (!file) {
      new Notice(`附件尚未同步到本地：${attachment.name}`);
      return;
    }
    try {
      const app = this.app as AppWithPlugins;
      if (!app.openWithDefaultApp) throw new Error("当前 Obsidian 版本无法调用系统应用");
      await app.openWithDefaultApp(file.path);
    } catch (error) {
      new Notice(`打开失败：${errorMessage(error)}`);
    }
  }

  public previewImage(
    url: string,
    name: string,
    mobileActions?: { onSaveToGallery?: () => void; onShare?: () => void },
  ): void {
    this.showImages([{ url, name, ...mobileActions }], 0);
  }

  private showImages(images: PreviewImage[], index: number): void {
    const modal = new Modal(this.app);
    const { name, url } = images[index];
    modal.setTitle(name);
    modal.modalEl.addClass("obsidian-memos-image-preview");
    const host = images.length > 1 ? modal.contentEl.createDiv({ cls: "obsidian-memos-gallery" }) : modal.contentEl;
    const img = host.createEl("img", { attr: { src: url, alt: name } });
    if (images.length > 1) {
      for (const step of [-1, 1]) {
        const side = step < 0 ? "left" : "right";
        const button = host.createEl("button", {
          cls: `clickable-icon obsidian-memos-gallery-${side}`,
          attr: { type: "button", "aria-label": step < 0 ? "上一张" : "下一张" },
        });
        setIcon(button, "chevron-" + side);
        button.addEventListener("click", () => {
          index = (index + step + images.length) % images.length;
          const next = images[index];
          modal.setTitle(next.name);
          img.alt = next.name;
          img.src = next.url;
        });
      }
    }
    if (img && Platform?.isMobile && (images[index].onSaveToGallery || images[index].onShare)) {
      img.addEventListener("contextmenu", (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const mobileActions = images[index];
        const menu = new Menu();
        if (mobileActions.onSaveToGallery) {
          menu.addItem((entry) => entry.setTitle("保存到相册").setIcon("image-down").onClick(mobileActions.onSaveToGallery!));
        }
        if (mobileActions.onShare) {
          menu.addItem((entry) => entry.setTitle("转发").setIcon("share-2").onClick(mobileActions.onShare!));
        }
        menu.showAtMouseEvent(event);
      });
    }
    modal.open();
  }

  public getResourceUrl(attachment: MemoAttachment): string | undefined {
    if (attachment.localPath) return this.app.vault.adapter.getResourcePath(attachment.localPath);
    if (attachment.original) return undefined;
    const file = this.resolveAttachmentFile(attachment);
    if (file) return this.app.vault.getResourcePath(file);
    return this.getFastNoteSyncFileUrl(attachment.path, true);
  }

  private async loadValidatedAttachmentData(attachment: MemoAttachment): Promise<ArrayBuffer | undefined> {
    const data = await this.readAttachmentBinary(attachment);
    if (!data) {
      new Notice(`附件尚未同步到本地：${attachment.name}（若使用 Fast Note Sync，请检查附件是否超过同步大小限制或仍在同步）`);
      return undefined;
    }
    if (attachment.managed && attachment.size !== undefined && attachment.size > 0 && data.byteLength === 0) {
      throw new Error("附件尚未同步完成（本地文件为空），请等待同步完成或重新上传原文件");
    }
    return data;
  }

  private async loadValidatedExternalData(file: File): Promise<ArrayBuffer> {
    const data = await file.arrayBuffer();
    if (data.byteLength !== file.size) throw new Error("附件读取不完整，请重新选择原文件");
    return data;
  }

  public async downloadAttachment(attachment: MemoAttachment): Promise<void> {
    try {
      const data = await this.loadValidatedAttachmentData(attachment);
      if (!data) return;
      await exportBinaryFile(this.app, data, attachment.name, attachment.mime || inferMime(attachment.name));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`下载失败：${errorMessage(error)}`);
    }
  }

  public async downloadExternalFile(file: File): Promise<void> {
    try {
      const data = await this.loadValidatedExternalData(file);
      await exportBinaryFile(this.app, data, file.name, file.type || inferMime(file.name));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`下载失败：${errorMessage(error)}`);
    }
  }

  public async saveAttachmentToGallery(attachment: MemoAttachment): Promise<void> {
    try {
      const data = await this.loadValidatedAttachmentData(attachment);
      if (!data) return;
      await saveMediaToGallery(this.app, data, attachment.name, attachment.mime || inferMime(attachment.name));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`保存到相册失败：${errorMessage(error)}`);
    }
  }

  public async saveExternalFileToGallery(file: File): Promise<void> {
    try {
      const data = await this.loadValidatedExternalData(file);
      await saveMediaToGallery(this.app, data, file.name, file.type || inferMime(file.name));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`保存到相册失败：${errorMessage(error)}`);
    }
  }

  public async shareAttachment(attachment: MemoAttachment): Promise<void> {
    try {
      const data = await this.loadValidatedAttachmentData(attachment);
      if (!data) return;
      await shareBinaryFile(this.app, data, attachment.name, attachment.mime || inferMime(attachment.name), "转发");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`转发失败：${errorMessage(error)}`);
    }
  }

  public async shareExternalFile(file: File): Promise<void> {
    try {
      const data = await this.loadValidatedExternalData(file);
      await shareBinaryFile(this.app, data, file.name, file.type || inferMime(file.name), "转发");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      new Notice(`转发失败：${errorMessage(error)}`);
    }
  }

  public async deleteManagedAttachment(attachment: MemoAttachment): Promise<void> {
    if (!attachment.managed) return;
    const file = this.resolveAttachmentFile(attachment);
    if (file instanceof TFile) {
      await this.app.fileManager.trashFile(file);
    }
    const match = /(?:^|\/)original-video-([a-f0-9]{32})(\.[a-z0-9]+)$/.exec(attachment.path);
    if (match) {
      const folder = this.app.vault.getAbstractFileByPath(attachment.path + ".parts");
      if (folder instanceof TFolder && folder.children.every(f => /^[a-f0-9]{64}\.bin$/.test(f.name))) await this.app.fileManager.trashFile(folder);
      const cache = ".wxbridge-originals/" + match[1] + match[2];
      if (await this.app.vault.adapter.exists(cache)) await this.app.vault.adapter.remove(cache);
    }
  }

  public async isAttachmentReferenced(path: string, excludingMemoPath?: string): Promise<boolean> {
    const memos = await this.repository.getMemos();
    return memos.some((memo) => memo.file.path !== excludingMemoPath && (memo.attachments.some((attachment) => attachment.path === path) || bridgeVideos(memo.frontmatter).some(v => v.path === path)));
  }

  private chooseVaultFile(title: string, predicate: (file: TFile) => boolean): Promise<TFile | undefined> {
    return new Promise((resolve) => {
      new VaultFileSuggestModal(this.app, title, this.app.vault.getFiles().filter(predicate), resolve).open();
    });
  }

  private uniqueAttachmentPath(originalName: string): string {
    const safeName = sanitizeFilename(originalName);
    const prefix = formatMemoBasename(new Date());
    const extensionIndex = safeName.lastIndexOf(".");
    const stem = extensionIndex > 0 ? safeName.slice(0, extensionIndex) : safeName;
    const extension = extensionIndex > 0 ? safeName.slice(extensionIndex) : "";
    let suffix = 0;
    while (true) {
      const candidate = normalizePath(`${this.folder}/${prefix}-${stem}${suffix === 0 ? "" : `-${suffix}`}${extension}`);
      if (!this.app.vault.getAbstractFileByPath(candidate)) {
        return candidate;
      }
      suffix += 1;
    }
  }

  private async ensureFolder(folderPath: string): Promise<void> {
    const segments = normalizeMemoFolder(folderPath).split("/");
    let current = "";
    for (const segment of segments) {
      current = normalizePath(current ? `${current}/${segment}` : segment);
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`附件目录被文件占用：${current}`);
      try { await this.app.vault.createFolder(current); }
      catch (error) { if (!await this.app.vault.adapter.exists(current)) throw error; }
    }
  }
}

class VaultFileSuggestModal extends FuzzySuggestModal<TFile> {
  private selected = false;

  public constructor(
    app: App,
    title: string,
    private readonly files: TFile[],
    private readonly resolve: (file: TFile | undefined) => void,
  ) {
    super(app);
    this.setPlaceholder(title);
  }

  public getItems(): TFile[] {
    return this.files;
  }

  public getItemText(item: TFile): string {
    return item.path;
  }

  public onChooseItem(item: TFile): void {
    this.selected = true;
    this.resolve(item);
  }

  public override onClose(): void {
    super.onClose();
    if (!this.selected) {
      this.resolve(undefined);
    }
  }
}

function sanitizeFilename(name: string): string {
  const sanitized = Array.from(name.trim(), char => char.charCodeAt(0) < 32 ? "-" : char).join("").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").replace(/[. ]+$/, "") || "attachment";
  // Leave room for the timestamp and collision suffix on byte-limited file systems.
  const encoder = new TextEncoder();
  const ext = sanitized.match(/\.[a-zA-Z0-9]{1,16}$/)?.[0] ?? "";
  const stem = ext ? sanitized.slice(0, -ext.length) : sanitized;
  let bytes = ext.length;
  let result = "";
  for (const character of stem) {
    bytes += encoder.encode(character).length;
    if (bytes > 220) break;
    result += character;
  }
  return (result || "attachment") + ext;
}

export function isMediaAttachment(name: string, mime?: string): boolean {
  const effectiveMime = (mime && mime !== "application/octet-stream" ? mime : inferMime(name)).toLowerCase();
  return effectiveMime.startsWith("image/") || effectiveMime.startsWith("video/");
}

export function isWordDocument(name: string, mime: string): boolean {
  return /\.(docx?|docm|dotx?|dotm|rtf)$/i.test(name)
    || /msword|wordprocessingml|ms-word/i.test(mime);
}

export function inferMime(filename: string): string {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  const mimeByExtension: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
    mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
    mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
    pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bmp: "image/bmp", avif: "image/avif", heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff",
    m4v: "video/mp4", mkv: "video/x-matroska", avi: "video/x-msvideo", flac: "audio/flac", aac: "audio/aac",
    zip: "application/zip", "7z": "application/x-7z-compressed", rar: "application/vnd.rar", gz: "application/gzip", tar: "application/x-tar",
    txt: "text/plain", md: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json", rtf: "application/rtf",
  };
  return mimeByExtension[extension] ?? "application/octet-stream";
}
