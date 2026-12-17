import { requireApiVersion, type DataAdapter } from "obsidian";
import type { MemoFrontmatter } from "../types";
import { excludeFromAndroidGallery } from "./AndroidGallery";

export interface BridgeVideo {
  token: string;
  path: string;
  poster?: string;
  width?: number;
  height?: number;
  duration?: number;
  size?: number;
  parts?: string[];
}

const tokenPattern = /^[a-f0-9]{32}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const positive = (n: unknown): number | undefined => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;

export function bridgeVideos(meta: MemoFrontmatter): BridgeVideo[] {
  if (meta.source !== "wechat" || !Array.isArray(meta.wxbridgeVideos)) return [];
  return meta.wxbridgeVideos.flatMap((value: unknown) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    if (typeof row.token !== "string" || !tokenPattern.test(row.token) || typeof row.path !== "string") return [];
    if (row.path && (row.path.includes("\\") || row.path.split("/").some(p => !p || p.startsWith(".")) ||
      !/\.(mp4|mov|webm|m4v|mkv|ogv|3gp|avi)$/i.test(row.path))) return [];
    const parts = Array.isArray(row.parts) && row.parts.length && row.parts.every(h => typeof h === "string" && hashPattern.test(h))
      ? row.parts as string[] : undefined;
    return [{ token: row.token, path: row.path, size: positive(row.size), parts,
      poster: typeof row.poster === "string" && /^[A-Za-z0-9+/]+=*$/.test(row.poster) ? "data:image/jpeg;base64," + row.poster : undefined,
      width: positive(row.width), height: positive(row.height), duration: positive(row.duration) }];
  });
}

// Remove only the bridge-generated representation. Keep user embeds, transcript and adjacent prose.
export function withoutBridgeEmbed(body: string, video: BridgeVideo): string {
  const lines = body.split("\n");
  return lines.filter((line, i) => {
    const text = line.trim();
    const marker = "<!-- wxbridge-video:" + video.token + " -->";
    if (text === marker || (lines[i - 1]?.trim() === marker && text.startsWith('<img alt="视频封面"'))) return false;
    if (video.path && (text === "![[" + video.path + "]]" || text === "![[" + video.path + "|320]]")) return false;
    if (/^<iframe title="原位播放视频"/.test(text) && text.includes("/card/" + video.token + "#")) return false;
    if (/^<video controls /.test(text) && text.includes("/inline/" + video.token)) return false;
    if (/^<img /.test(text) && text.includes('usemap="#wx-' + video.token)) return false;
    return !(text.startsWith('<map name="wx-' + video.token + '"'));
  }).join("\n");
}

async function ensureDirectory(adapter: DataAdapter, folder: string): Promise<void> {
  if (await adapter.exists(folder)) return;
  try { await adapter.mkdir(folder); } catch (error) { if (!await adapter.exists(folder)) throw error; }
}

export async function requestBridgeVideo(adapter: DataAdapter, memoFolder: string, token: string): Promise<void> {
  if (!tokenPattern.test(token)) throw new Error("无效的视频标识");
  const folder = memoFolder + "/_wxbridge_requests";
  await ensureDirectory(adapter, folder);
  await adapter.write(folder + "/" + token + ".md", "接收视频\n");
}

// OBbridge publishes the file and chunks before it writes the path and size into the memo.
// Count only visible files. A sync tool's temporary file can be preallocated to its final size.
export async function pendingVideoBytes(adapter: DataAdapter, folder: string, token: string, active = new Map<string, number>()): Promise<number> {
  if (!tokenPattern.test(token)) return 0;
  const prefix = folder + "/original-video-" + token + ".";
  const entries = await adapter.exists(folder) ? await adapter.list(folder) : { files: [], folders: [] };
  const matches = (path: string) => path.startsWith(prefix) && /^(mp4|mov|webm|m4v|mkv|ogv|3gp|avi)$/i.test(path.slice(prefix.length));
  const full = entries.files.find(matches);
  const parts = entries.folders.find(p => p.endsWith(".parts") && matches(p.slice(0, -6)));
  let bytes = full ? (await adapter.stat(full))?.size ?? 0 : 0;
  const chunks = new Set(parts ? (await adapter.list(parts)).files.filter(p => /[/][a-f0-9]{64}\.bin$/.test(p)) : []);
  for (const [path, count] of active) {
    if (matches(path)) bytes = Math.max(bytes, count);
    else if (matches(path.replace(/\.parts\/[a-f0-9]{64}\.bin$/, ""))) chunks.add(path);
  }
  const sizes = await Promise.all([...chunks].map(async p => Math.max(active.get(p) ?? 0, (await adapter.stat(p))?.size ?? 0)));
  return Math.max(bytes, sizes.reduce((a, b) => a + b, 0));
}

export async function videoDigest(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export function cachePath(video: BridgeVideo): string {
  const ext = /\.(mp4|mov|webm|m4v|mkv|ogv|3gp|avi)$/i.exec(video.path);
  if (!ext || !tokenPattern.test(video.token)) throw new Error("无效的视频缓存路径");
  return ".wxbridge-originals/" + video.token + ext[0];
}

export class BridgeVideoFiles {
  public async clearCache(adapter: DataAdapter, video: BridgeVideo): Promise<number> {
    if (this.active.has(video.path)) throw new Error("视频正在合并，请稍后重试");
    const path = cachePath(video);
    const stat = await adapter.stat(path);
    if (stat?.type !== "file") return 0;
    await adapter.remove(path);
    return stat.size;
  }

  private readonly active = new Map<string, Promise<string>>();

  public async localPath(adapter: DataAdapter, video: BridgeVideo, onProgress?: (percent: number, bytes: number) => void, active = new Map<string, number>()): Promise<string | undefined> {
    if (!video.path) return;
    const file = await adapter.stat(video.path);
    if (file?.type === "file" && file.size && (!video.size || video.size === file.size)) return video.path;
    const size = video.size;
    if (!size) return;
    const fileBytes = Math.max(active.get(video.path) ?? 0, file?.type === "file" && file.size < size ? file.size : 0);
    const folder = ".wxbridge-originals";
    const cached = cachePath(video);
    if ((await adapter.stat(cached))?.size === size) return cached;
    const parts = video.parts;
    if (!parts) {
      onProgress?.(Math.min(99, Math.floor(100 * fileBytes / size)), fileBytes);
      return;
    }
    const paths = parts.map(hash => video.path + ".parts/" + hash + ".bin");
    const stats = await Promise.all(paths.map(path => adapter.stat(path)));
    const partBytes = stats.reduce((n, stat) => n + (stat?.type === "file" ? stat.size : 0), 0);
    // The single file and the parts are alternative copies of the same video.
    const staged = stats.reduce((n, stat, i) => n + Math.max(stat?.size ?? 0, active.get(paths[i]) ?? 0), 0);
    const received = Math.min(size, Math.max(fileBytes, staged));
    onProgress?.(Math.min(99, Math.floor(100 * received / size)), received);
    if (partBytes !== size || stats.some(stat => stat?.type !== "file" || !stat.size)) return;
    let assembly = this.active.get(video.path);
    if (!assembly) {
      assembly = this.assemble(adapter, folder, cached, paths, parts, size).finally(() => this.active.delete(video.path));
      this.active.set(video.path, assembly);
    }
    return assembly;
  }

  public async restore(adapter: DataAdapter, video: BridgeVideo, read: (path: string) => Promise<ArrayBuffer>,
    progress: (percent: number, bytes: number) => void): Promise<string> {
    if (!video.size) throw new Error("未知的视频大小");
    const current = this.active.get(video.path);
    if (current) return current;
    const paths = video.parts?.map(hash => video.path + ".parts/" + hash + ".bin") ?? [video.path];
    const job = this.assemble(adapter, ".wxbridge-originals", cachePath(video), paths, video.parts ?? [], video.size, read, progress)
      .finally(() => this.active.delete(video.path));
    this.active.set(video.path, job);
    return job;
  }

  private async assemble(adapter: DataAdapter, folder: string, cached: string, paths: string[], parts: string[], size: number,
    read = (path: string) => adapter.readBinary(path), progress?: (percent: number, bytes: number) => void): Promise<string> {
    await ensureDirectory(adapter, folder);
    await excludeFromAndroidGallery(adapter, folder);
    const temp = cached + ".assembling";
    try {
      const buffer = requireApiVersion("1.12.3") ? undefined : new Uint8Array(size);
      await adapter.writeBinary(temp, new ArrayBuffer(0));
      let offset = 0;
      for (const [index, path] of paths.entries()) {
        const data = await read(path);
        if (!data.byteLength || offset + data.byteLength > size) throw new Error("视频数据大小不符");
        if (parts.length && await videoDigest(data) !== parts[index]) throw new Error("视频分片校验失败，请重新同步附件");
        if (requireApiVersion("1.12.3")) await adapter.appendBinary(temp, data);
        else buffer?.set(new Uint8Array(data), offset);
        offset += data.byteLength;
        progress?.(Math.min(99, Math.floor(100 * offset / size)), offset);
      }
      if (offset !== size) throw new Error("视频未接收完整");
      if (buffer) await adapter.writeBinary(temp, buffer.buffer);
      if ((await adapter.stat(temp))?.size !== size) throw new Error("视频未接收完整");
      if (await adapter.exists(cached)) await adapter.remove(cached);
      await adapter.rename(temp, cached);
      return cached;
    } finally { if (await adapter.exists(temp)) await adapter.remove(temp); }
  }
}
