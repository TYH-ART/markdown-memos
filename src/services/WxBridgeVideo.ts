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

export class BridgeVideoFiles {
  private readonly active = new Map<string, Promise<string>>();

  public async localPath(adapter: DataAdapter, video: BridgeVideo, onProgress?: (percent: number) => void): Promise<string | undefined> {
    if (!video.path) return;
    const file = await adapter.stat(video.path);
    if (file?.type === "file" && file.size && (!video.size || video.size === file.size)) return video.path;
    const size = video.size;
    if (!size) return;
    const fileBytes = file?.type === "file" && file.size < size ? file.size : 0;
    const parts = video.parts;
    if (!parts) {
      onProgress?.(Math.floor(100 * fileBytes / size));
      return;
    }
    const folder = ".wxbridge-originals";
    const cached = folder + "/" + video.token + "." + video.path.split(".").pop();
    if ((await adapter.stat(cached))?.size === size) return cached;
    const paths = parts.map(hash => video.path + ".parts/" + hash + ".bin");
    const stats = await Promise.all(paths.map(path => adapter.stat(path)));
    const partBytes = stats.reduce((n, stat) => n + (stat?.type === "file" ? stat.size : 0), 0);
    // The single file and the parts are alternative copies of the same video.
    onProgress?.(Math.min(99, Math.floor(100 * Math.max(fileBytes, partBytes) / size)));
    if (partBytes !== size || stats.some(stat => stat?.type !== "file" || !stat.size)) return;
    let assembly = this.active.get(video.path);
    if (!assembly) {
      assembly = this.assemble(adapter, folder, cached, paths, parts, size).finally(() => this.active.delete(video.path));
      this.active.set(video.path, assembly);
    }
    return assembly;
  }

  private async assemble(adapter: DataAdapter, folder: string, cached: string, paths: string[], parts: string[], size: number): Promise<string> {
    await ensureDirectory(adapter, folder);
    await excludeFromAndroidGallery(adapter, folder);
    const temp = cached + ".assembling";
    try {
      const buffer = requireApiVersion("1.12.3") ? undefined : new Uint8Array(size);
      await adapter.writeBinary(temp, new ArrayBuffer(0));
      let offset = 0;
      for (const [index, path] of paths.entries()) {
        const data = await adapter.readBinary(path);
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), b => b.toString(16).padStart(2, "0")).join("");
        if (digest !== parts[index]) throw new Error("视频分片校验失败，请重新同步附件");
        if (requireApiVersion("1.12.3")) await adapter.appendBinary(temp, data);
        else buffer?.set(new Uint8Array(data), offset);
        offset += data.byteLength;
      }
      if (buffer) await adapter.writeBinary(temp, buffer.buffer);
      if ((await adapter.stat(temp))?.size !== size) throw new Error("视频未接收完整");
      if (await adapter.exists(cached)) await adapter.remove(cached);
      await adapter.rename(temp, cached);
      return cached;
    } finally { if (await adapter.exists(temp)) await adapter.remove(temp); }
  }
}
