import { App, arrayBufferToBase64, FuzzySuggestModal, Modal, normalizePath, Notice, Platform, TFolder } from "obsidian";

import { getDesktopDialog } from "./DesktopDialog";

interface MobileFilePlugins {
  Filesystem?: {
    writeFile(options: { path: string; directory: string; data: string; recursive: boolean }): Promise<{ uri: string }>;
    stat?(options: { path: string; directory: string }): Promise<unknown>;
  };
  Share?: { share(options: { title: string; url: string; dialogTitle: string }): Promise<unknown> };
  Media?: {
    savePhoto?(options: { path: string; albumIdentifier?: string }): Promise<unknown>;
    saveVideo?(options: { path: string; albumIdentifier?: string }): Promise<unknown>;
  };
}

// A desktop path may be meaningless on another device sharing the same vault.
const downloadKey = "markdown-memos-download-folder";

export function getDownloadFolder(app: App): string {
  const value: unknown = app.loadLocalStorage?.(downloadKey);
  return typeof value === "string" ? value.trim() : "";
}

export function setDownloadFolder(app: App, folder: string): void {
  app.saveLocalStorage?.(downloadKey, folder.trim());
}

async function askDesktopPath(app: App, suggested: string): Promise<string | undefined> {
  if (!Platform.isDesktop || !Platform.isDesktopApp) return;
  const path = await import("path");
  return new Promise(resolve => {
    const modal = new Modal(app);
    modal.setTitle("选择下载位置");
    const input = modal.contentEl.createEl("input", { value: suggested, placeholder: "输入完整保存路径（包含文件名）" });
    const button = modal.contentEl.createEl("button", { text: "保存", cls: "mod-cta" });
    button.onclick = () => {
      if (!path.isAbsolute(input.value)) { new Notice("请输入包含文件名的绝对路径"); return; }
      resolve(input.value);
      modal.close();
    };
    modal.onClose = () => resolve(undefined);
    modal.open();
  });
}

async function writeDesktopFile(app: App, folder: string, name: string, bytes: Uint8Array): Promise<string | undefined> {
  if (!Platform.isDesktop || !Platform.isDesktopApp) return;
  const fs = await import("fs/promises");
  const path = await import("path");
  if (folder) {
    if (!path.isAbsolute(folder)) throw new Error("请在插件设置中填写绝对下载路径");
    await fs.mkdir(folder, { recursive: true });
    const { name: stem, ext } = path.parse(name);
    for (let index = 0; ; index++) {
      const dest = path.join(folder, index ? `${stem} (${index})${ext}` : name);
      try {
        await fs.writeFile(dest, bytes, { flag: "wx" });
        return dest;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }
  const dialog = await getDesktopDialog();
  let dest: string | undefined;
  if (dialog) {
    const result = await dialog.showSaveDialog({ defaultPath: name, properties: ["showOverwriteConfirmation"] });
    if (!result.canceled) dest = result.filePath;
  } else {
    const win = app.workspace?.containerEl.ownerDocument.defaultView as (Window & {
      showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
    }) | null;
    if (win?.showSaveFilePicker) {
      const handle = await win.showSaveFilePicker({ suggestedName: name });
      const writer = await handle.createWritable();
      await writer.write(new Blob([new Uint8Array(bytes)]));
      await writer.close();
      new Notice(`已下载：${handle.name}`);
      return;
    }
    const os = await import("os");
    dest = await askDesktopPath(app, path.join(os.homedir(), name));
  }
  if (dest) await fs.writeFile(dest, bytes, { flag: dialog ? "w" : "wx" });
  return dest;
}

async function saveInVault(app: App, folder: string, name: string, data: ArrayBuffer): Promise<void> {
  if (folder !== "/" && (folder.startsWith("/") || folder.includes("\\") || folder.split("/").some(part => part === ".." || part === ".") || folder.includes(":"))) {
    throw new Error("请填写库内文件夹名称，例如 Downloads");
  }
  const dir = folder === "/" ? "" : normalizePath(folder);
  if (dir) {
    let current = "";
    for (const segment of dir.split("/").filter(Boolean)) {
      current = normalizePath(current ? `${current}/${segment}` : segment);
      if (!app.vault.getAbstractFileByPath(current)) await app.vault.createFolder(current);
    }
  }
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 0; ; i++) {
    const file = i ? `${stem} (${i})${ext}` : name;
    const dest = normalizePath(dir ? `${dir}/${file}` : file);
    if (app.vault.getAbstractFileByPath(dest)) continue;
    await app.vault.createBinary(dest, data);
    new Notice(`已下载到库内：${dest}`);
    return;
  }
}

const systemPicker = Symbol("system-picker");

function chooseMobileFolder(app: App, allowSystem: boolean): Promise<string | typeof systemPicker | undefined> {
  return new Promise(resolve => {
    type Choice = TFolder | typeof systemPicker;
    class FolderPicker extends FuzzySuggestModal<Choice> {
      getItems(): Choice[] {
        const folders = app.vault.getAllFolders(true);
        return allowSystem ? [systemPicker, ...folders] : folders;
      }
      getItemText(folder: Choice): string { return folder === systemPicker ? "打开系统保存或分享菜单…" : "库内：" + folder.path; }
      onChooseItem(folder: Choice): void { resolve(folder === systemPicker ? folder : folder.path); }
      override onClose(): void { super.onClose(); window.setTimeout(() => resolve(undefined), 0); }
    }
    const picker = new FolderPicker(app);
    picker.setPlaceholder("选择附件下载位置");
    picker.open();
  });
}

export async function exportBinaryFile(app: App, data: ArrayBuffer, name: string, mime: string): Promise<void> {
  const folder = getDownloadFolder(app);
  name = name.replace(/[\\/:*?"<>|]/g, "-").replace(/^[.]+$|[. ]+$/g, "") || "attachment";
  if (Platform.isDesktop && Platform.isDesktopApp) {
    const bytes = new Uint8Array(data);
    const dest = await writeDesktopFile(app, folder, name, bytes);
    if (!dest) return;
    const fs = await import("fs/promises");
    const saved = await fs.readFile(dest);
    if (saved.length !== bytes.length || !saved.every((byte, index) => byte === bytes[index])) {
      throw new Error("导出文件校验失败，请重新下载");
    }
    new Notice(`已下载到：${dest}`);
    return;
  }
  if (folder) return saveInVault(app, folder, name, data);

  const plugins = (window as Window & { Capacitor?: { Plugins?: MobileFilePlugins } }).Capacitor?.Plugins;
  const nativeShare = Boolean(plugins?.Filesystem && plugins.Share);
  const file = nativeShare ? undefined : new File([data], name, { type: mime || "application/octet-stream" });
  const selected = await chooseMobileFolder(app, nativeShare || Boolean(file && navigator.canShare?.({ files: [file] })));
  if (selected === undefined) return;
  if (selected !== systemPicker) return saveInVault(app, selected, name, data);
  if (plugins?.Filesystem && plugins.Share) {
    const { uri } = await plugins.Filesystem.writeFile({
      path: `markdown-memos-exports/${Date.now()}-${Math.random().toString(36).slice(2)}/${name}`,
      directory: "CACHE",
      // Capacitor requires base64 with no text encoding for binary writes.
      data: arrayBufferToBase64(data),
      recursive: true,
    });
    try {
      await plugins.Share.share({ title: name, url: uri, dialogTitle: "保存附件" });
    } catch (error) {
      if (error instanceof Error && (error.name === "AbortError" || /cancel/i.test(error.message))) return;
      throw error;
    }
    return;
  }

  if (file) {
    await triggerWebShareModal(app, file, "保存附件", "选择保存位置");
    return;
  }

}

function getMobileFilePlugins(): MobileFilePlugins | undefined {
  return (window as Window & { Capacitor?: { Plugins?: MobileFilePlugins } }).Capacitor?.Plugins;
}

function isAndroidDevice(): boolean {
  if (Platform?.isAndroidApp) return true;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /android/i.test(ua);
}

function isShareCanceled(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /cancel/i.test(error.message));
}

function extensionForMime(mime: string): string {
  const normalized = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "image/bmp": ".bmp",
    "image/avif": ".avif",
    "image/svg+xml": ".svg",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/x-matroska": ".mkv",
    "video/x-msvideo": ".avi",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/ogg": ".ogg",
    "application/pdf": ".pdf",
    "application/zip": ".zip",
  };
  return map[normalized] ?? "";
}

function ensureSafeFilename(rawName: string, mime: string): string {
  const cleaned = rawName.replace(/[\\/:*?"<>|]/g, "-").replace(/^[.]+$|[. ]+$/g, "") || "attachment";
  const dot = cleaned.lastIndexOf(".");
  if (dot > 0 && dot < cleaned.length - 1) {
    return cleaned.slice(0, dot) + cleaned.slice(dot).toLowerCase();
  }
  return cleaned + extensionForMime(mime);
}

function cacheShareFilename(safeName: string, mime: string): string {
  const isMedia = mime.startsWith("image/") || mime.startsWith("video/");
  const dot = safeName.lastIndexOf(".");
  const ext = dot > 0 ? safeName.slice(dot).toLowerCase() : extensionForMime(mime);
  // Android's MimeTypeMap.getFileExtensionFromUrl fails on spaces or non-ASCII
  // filenames and falls back to */*, which hides social targets like Douyin/WeChat.
  if (isMedia && !/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    return `media-${Date.now()}${ext}`;
  }
  return safeName.replace(/\s+/g, "_");
}

async function writeCacheFile(plugins: MobileFilePlugins, data: ArrayBuffer, filename: string): Promise<string> {
  const result = await plugins.Filesystem!.writeFile({
    path: `markdown-memos-exports/${Date.now()}-${Math.random().toString(36).slice(2)}/${filename}`,
    directory: "CACHE",
    data: arrayBufferToBase64(data),
    recursive: true,
  });
  return result.uri;
}

async function triggerWebShareModal(app: App, file: File, title: string, buttonLabel: string): Promise<void> {
  // Reading the vault can consume iOS's transient user activation. A fresh
  // tap after preparation lets the native share sheet open reliably.
  await new Promise<void>((resolve, reject) => {
    const modal = new Modal(app);
    modal.setTitle(title);
    modal.contentEl.createEl("p", { text: file.name });
    const button = modal.contentEl.createEl("button", { text: buttonLabel, cls: "mod-cta" });
    modal.onClose = () => resolve();
    button.addEventListener("click", () => {
      void navigator.share({ files: [file], title: file.name }).then(() => modal.close(), (error: unknown) => {
        if (isShareCanceled(error)) {
          modal.close();
          return;
        }
        reject(error instanceof Error ? error : new Error(String(error)));
        modal.close();
      });
    });
    modal.open();
  });
}

export async function shareBinaryFile(
  app: App,
  data: ArrayBuffer,
  name: string,
  mime: string,
  dialogTitle = "转发",
): Promise<void> {
  const safeName = ensureSafeFilename(name, mime);
  const plugins = getMobileFilePlugins();
  if (plugins?.Filesystem && plugins.Share) {
    const cacheName = cacheShareFilename(safeName, mime);
    const uri = await writeCacheFile(plugins, data, cacheName);
    try {
      await plugins.Share.share({ title: safeName, url: uri, dialogTitle });
    } catch (error) {
      if (isShareCanceled(error)) return;
      throw error;
    }
    return;
  }

  const file = new File([data], safeName, { type: mime || "application/octet-stream" });
  if (typeof navigator !== "undefined" && typeof navigator.share === "function" && (navigator.canShare?.({ files: [file] }) ?? true)) {
    try {
      await navigator.share({ files: [file], title: safeName });
      return;
    } catch (error) {
      if (isShareCanceled(error)) return;
      if (error instanceof Error && error.name === "NotAllowedError") {
        await triggerWebShareModal(app, file, dialogTitle, dialogTitle);
        return;
      }
      throw error;
    }
  }
  throw new Error("当前设备不支持系统转发");
}

async function uniqueExternalPath(plugins: MobileFilePlugins, folder: string, filename: string): Promise<string> {
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  if (typeof plugins.Filesystem?.stat !== "function") {
    return `${folder}/${stem}-${Date.now()}${ext}`;
  }
  for (let index = 0; index < 1000; index += 1) {
    const candidate = `${folder}/${index === 0 ? filename : `${stem} (${index})${ext}`}`;
    try {
      await plugins.Filesystem.stat({ path: candidate, directory: "EXTERNAL_STORAGE" });
    } catch {
      return candidate;
    }
  }
  return `${folder}/${stem}-${Date.now()}${ext}`;
}

export async function saveMediaToGallery(app: App, data: ArrayBuffer, name: string, mime: string): Promise<void> {
  const safeName = ensureSafeFilename(name, mime);
  const isVideo = mime.startsWith("video/");
  const plugins = getMobileFilePlugins();

  if (plugins?.Filesystem && plugins.Media) {
    const saveFn = isVideo ? plugins.Media.saveVideo : plugins.Media.savePhoto;
    if (typeof saveFn === "function") {
      try {
        const uri = await writeCacheFile(plugins, data, cacheShareFilename(safeName, mime));
        await saveFn({ path: uri });
        new Notice("已保存到相册");
        return;
      } catch {
        // Fall through to Android public DCIM write or native share sheet.
      }
    }
  }

  if (isAndroidDevice() && plugins?.Filesystem) {
    try {
      const destPath = await uniqueExternalPath(plugins, "DCIM/MarkdownMemos", safeName);
      await plugins.Filesystem.writeFile({
        path: destPath,
        directory: "EXTERNAL_STORAGE",
        data: arrayBufferToBase64(data),
        recursive: true,
      });
      new Notice(`已保存到相册：${destPath}`);
      return;
    } catch {
      // If external storage is unavailable, fall back to the native system sheet.
    }
  }

  await shareBinaryFile(app, data, safeName, mime, "保存到相册");
}
