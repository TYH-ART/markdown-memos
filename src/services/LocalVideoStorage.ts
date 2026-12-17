import { requestUrl, type App, type DataAdapter } from "obsidian";
import { cachePath, videoDigest, type BridgeVideo, type BridgeVideoFiles } from "./WxBridgeVideo";

interface DownloadSession {
  path: string;
  size?: number;
  tempDir?: string;
  downloadedChunks?: Set<number>;
  chunks?: Map<number, ArrayBuffer>;
}

interface SyncClient {
  fileDownloadSessions?: Map<string, DownloadSession>;
  settings?: { api?: string; apiToken?: string; vault?: string; syncEnabled?: boolean; syncUpdateDelay?: number };
  addIgnoredFile(path: string): void;
  removeIgnoredFile(path: string): void;
  isIgnoredFile(path: string): boolean;
  fileHashManager: { removeFileHash(path: string): void };
}

type SyncApp = App & {
  plugins?: { plugins?: Record<string, SyncClient | undefined> };
  internalPlugins?: { plugins?: { sync?: { instance?: { vaultID?: string; remoteVaultId?: string } } } };
};

// Fast Note Sync 2.4 stages desktop chunks on disk and small mobile downloads in memory.
export async function videoDownloads(app: SyncApp, video: BridgeVideo, folders: string[]) {
  const sessions = app.plugins?.plugins?.["fast-note-sync"]?.fileDownloadSessions;
  const bytes = new Map<string, number>();
  let total: number | undefined;
  for (const session of sessions?.values?.() ?? []) {
    const path = session.path;
    if (!path) continue;
    const original = path.replace(/\.parts\/[a-f0-9]{64}\.bin$/, "");
    if (video.path ? original !== video.path : !folders.some(folder => {
      const prefix = folder + "/original-video-" + video.token + ".";
      return original.startsWith(prefix) && /^(mp4|mov|webm|m4v|mkv|ogv|3gp|avi)$/i.test(original.slice(prefix.length));
    })) continue;
    if (original === path && session.size && session.size > 0) total = session.size;
    let received = 0;
    if (session.tempDir) {
      for (const index of session.downloadedChunks ?? []) {
        const stat = await app.vault.adapter.stat(session.tempDir + "/" + index + ".bin").catch(() => null);
        received += stat?.size ?? 0;
      }
    } else {
      for (const chunk of session.chunks?.values() ?? []) received += chunk.byteLength;
    }
    bytes.set(path, Math.max(received, bytes.get(path) ?? 0));
  }
  return { bytes, total };
}

export function fnsHashContent(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i++) hash = ((hash << 5) - hash + content.charCodeAt(i)) | 0;
  return String(hash);
}

class ScopeError extends Error {}

function connection(app: SyncApp) {
  const client = app.plugins?.plugins?.["fast-note-sync"];
  const settings = client?.settings;
  if (!client || !settings?.api || !settings.apiToken || !settings.vault) throw new Error("需要连接 Fast Note Sync 才能核对云端副本");
  const base = settings.api.replace(/\/+$/, "");
  const vault = settings.vault;
  const headers = { Authorization: "Bearer " + settings.apiToken, "x-client": "obsidian" };
  const token = settings.apiToken;
  const read = async (path: string, info: boolean) => {
    const params = new URLSearchParams({ vault, path, pathHash: fnsHashContent(path), isRecycle: "false", client: "obsidian" });
    if (!info) params.set("token", token);
    try {
      const response = await requestUrl({ url: base + "/api/file" + (info ? "/info?" : "?") + params.toString(), headers, throw: false });
      if (response.status === 200) {
        if (info || response.headers?.["content-type"]?.includes("application/json")) {
          const result = response.json as { code?: number };
          if (Number(result?.code) === 315) throw new ScopeError("同步令牌无权读取云端文件");
        }
        return response;
      }
    } catch (error) { if (error instanceof ScopeError) throw error; }
    throw new Error("无法读取云端视频，请检查网络和同步状态");
  };
  return { client, read, base, vault };
}

function partPaths(video: BridgeVideo): string[] {
  return video.parts?.map(hash => video.path + ".parts/" + hash + ".bin") ?? [];
}

// Only touch the generated name for this token. Never remove a directory recursively.
function validate(video: BridgeVideo, folders: string[]): void {
  const file = video.path.split("/").pop() ?? "";
  if (!video.size || !folders.some(folder => video.path === folder + "/" + file) ||
      !/^[\p{L}\p{N}_ .\-/]+$/u.test(video.path) || video.path.split("/").some(p => !p || p.startsWith(".")) ||
      file !== "original-video-" + cachePath(video).split("/").pop() ||
      video.parts?.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw new Error("无法确认原视频路径或大小，已保留文件");
}

async function protectSyncthing(adapter: DataAdapter, video: BridgeVideo): Promise<void> {
  if (!await adapter.exists(".stfolder")) return;
  const name = ".stignore";
  const old = await adapter.exists(name) ? await adapter.read(name) : "";
  const cache = cachePath(video);
  const rules = [video.path, video.path + ".parts", cache, cache + ".assembling"].map(path => "/" + path);
  const lines = old.split(/\r?\n/);
  const firstOverride = lines.findIndex(line => line.startsWith("!") || line.startsWith("#include"));
  const missing = rules.filter(rule => !lines.slice(0, firstOverride < 0 ? lines.length : firstOverride).includes(rule));
  if (missing.length) {
    const updated = missing.join("\n") + "\n" + old;
    await adapter.write(name, updated);
    // Allow a running folder watcher to pick up the device-local rules before removing any file.
    await new Promise<void>(resolve => window.setTimeout(resolve, 3000));
    if (await adapter.read(name) !== updated) throw new Error("无法确认 Syncthing 本机排除规则");
  }
}

export function localVideoKey(video: BridgeVideo): string {
  return "markdown-memos-offloaded-" + video.token;
}

export class LocalVideoStorage {
  constructor(private readonly app: SyncApp, private readonly files: BridgeVideoFiles) {}
  private busy = false;

  public async reset(video: BridgeVideo, folders: string[]): Promise<number | string> {
    try {
      return await this.offload(video, folders);
    } catch (error) {
      if (!(error instanceof ScopeError)) throw error;
      const adapter = this.app.vault.adapter;
      const cache = cachePath(video);
      const original = await adapter.stat(video.path);
      // A denied API request says nothing about whether a remote copy exists.
      // Discard only an identical private duplicate, never a synced file.
      if (original?.type === "file" && original.size === video.size &&
          (await adapter.stat(cache))?.size === video.size &&
          await videoDigest(await adapter.readBinary(video.path)) === await videoDigest(await adapter.readBinary(cache))) {
        await this.files.clearCache(adapter, video);
      }
      return "云端读取权限不足，已保留本机原片";
    }
  }

  public async offload(video: BridgeVideo, folders: string[]): Promise<number> {
    if (this.busy) throw new Error("正在清理其他视频，请稍后重试");
    this.busy = true;
    try {
      return await this.removeLocal(video, folders);
    } finally { this.busy = false; }
  }

  private async removeLocal(video: BridgeVideo, folders: string[]): Promise<number> {
    validate(video, folders);
    const sync = this.app.internalPlugins?.plugins?.sync?.instance;
    if (sync?.vaultID || sync?.remoteVaultId) throw new Error("当前仓库连接了 Obsidian Sync，无法保证仅删除本机文件");
    const { client, read, base, vault: vaultName } = connection(this.app);
    if (!client.settings?.syncEnabled || !client.addIgnoredFile || !client.removeIgnoredFile ||
        !client.isIgnoredFile || !client.fileHashManager?.removeFileHash) throw new Error("当前同步插件不支持安全清理");
    const vault = this.app.vault;
    const adapter = vault.adapter;
    const parts = partPaths(video);
    const sources = parts.length ? parts : [video.path];
    let total = 0;
    for (let i = 0; i < sources.length; i += 4) {
      const sizes = await Promise.all(sources.slice(i, i + 4).map(async path => {
        const response = await read(path, true);
        const info = (response.json as { data?: { path?: string; size?: number } }).data;
        if (info?.path !== path || !info.size || !Number.isSafeInteger(info.size) || info.size < 1) throw new Error("云端文件尚未同步完整");
        return info.size;
      }));
      total += sizes.reduce((a, b) => a + b, 0);
    }
    if (total !== video.size) throw new Error("云端视频大小不符，已保留本机文件");
    // Check the download route before making a local change.
    const sample = (await read(sources[0], false)).arrayBuffer;
    const fingerprint = await videoDigest(sample);
    if (parts.length ? fingerprint !== video.parts?.[0] : sample.byteLength !== video.size) {
      throw new Error("云端视频校验失败，已保留本机文件");
    }
    const paths = [...new Set([video.path, ...parts])];
    const local = [];
    for (const path of paths) {
      const stat = await adapter.stat(path);
      if (!stat) continue;
      const file = vault.getFileByPath(path);
      if (!file || file.path !== path || stat.type !== "file" || client.isIgnoredFile(path) ||
          (path === video.path && stat.size !== video.size)) throw new Error("视频正在同步或已更改，请稍后重试");
      if (!parts.length) {
        const localData = await adapter.readBinary(path);
        if (await videoDigest(localData) !== fingerprint) throw new Error("本机与云端原片不一致，已保留本机文件");
      }
      local.push({ file, path, size: stat.size, mtime: stat.mtime });
    }
    await protectSyncthing(adapter, video);
    const current = connection(this.app);
    if (current.client !== client || current.base !== base || current.vault !== vaultName) throw new Error("同步连接已切换");
    const key = localVideoKey(video);
    this.app.saveLocalStorage(key, video.path);
    if (this.app.loadLocalStorage(key) !== video.path) throw new Error("无法保存本机接收状态");
    let freed = 0;
    // Keep Fast Note Sync's per-file guard through its debounce and lock retry period.
    for (const { file, path, size, mtime } of local) {
      if (file.path !== path || file.stat.size !== size || file.stat.mtime !== mtime || client.isIgnoredFile(path)) {
        throw new Error("文件已变化，已停止清理");
      }
      client.addIgnoredFile(path);
      try {
        if (!client.isIgnoredFile(path)) throw new Error("未能隔离本机删除操作");
        await vault.delete(file);
        client.fileHashManager.removeFileHash(path);
        freed += size;
      } finally {
        window.setTimeout(() => client.removeIgnoredFile(path), Math.max(0, client.settings.syncUpdateDelay ?? 0) + 3000);
      }
    }
    return freed + await this.files.clearCache(adapter, video);
  }

  public async restore(video: BridgeVideo, progress: (percent: number, bytes: number) => void): Promise<string> {
    if (!video.path || this.app.loadLocalStorage(localVideoKey(video)) !== video.path) throw new Error("本机视频记录已变更");
    const { read } = connection(this.app);
    return this.files.restore(this.app.vault.adapter, video, async path => (await read(path, false)).arrayBuffer, progress);
  }
}
