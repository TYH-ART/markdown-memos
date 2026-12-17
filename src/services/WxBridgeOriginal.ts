import { excludeFromAndroidGallery } from "./AndroidGallery";
import { requestUrl, requireApiVersion, type DataAdapter } from "obsidian";
import type { MemoAttachment, MemoFrontmatter } from "../types";

export const originalThreshold = 20 * 1024 * 1024;

export function wxBridgeAttachments(meta: MemoFrontmatter, content: string): MemoAttachment[] {
  if (meta.source !== "wechat" || !Array.isArray(meta.wxbridgeDownloads)) return [];
  const links = new Map<string, string>();
  for (const match of content.matchAll(/\[(?:下载|下载原视频)\]\(<(https?:\/\/[^<>\s]+\/files\/([a-f0-9]{32}))>\)/gu)) {
    links.set(match[2], match[1]);
  }
  const attachments: MemoAttachment[] = [];
  for (const entry of meta.wxbridgeDownloads as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.token !== "string" || typeof row.name !== "string" || typeof row.size !== "number"
      || !Number.isSafeInteger(row.size) || row.size <= 0 || (row.size <= originalThreshold && !(typeof row.mime === "string" && row.mime.startsWith("video/")))) continue;
    const url = links.get(row.token);
    if (!url) continue;
    const ext = /\.[a-z0-9]{1,12}$/i.exec(row.name)?.[0] ?? ".bin";
    attachments.push({ path: `.wxbridge-originals/${row.token}${ext}`, name: row.name,
      size: row.size, mime: typeof row.mime === "string" ? row.mime : "application/octet-stream",
      managed: false, original: { token: row.token, url } });
    links.delete(row.token);
  }
  return attachments;
}

export class OriginalTransfers {
  private readonly active = new Map<string, { promise: Promise<void>; percent: number; listeners: Set<(p: number) => void> }>();

  public async clearVideo(adapter: DataAdapter, attachment: MemoAttachment): Promise<void> {
    const { path, original } = attachment;
    if (!original || !attachment.mime.startsWith("video/") ||
        !/^\.wxbridge-originals\/[a-f0-9]{32}\.[a-z0-9]{1,12}$/i.test(path) ||
        path.split("/")[1].split(".")[0] !== original.token) throw new Error("无效的视频缓存路径");
    if (this.active.has(path)) throw new Error("视频正在接收，请稍后重试");
    if (await adapter.exists(path)) await adapter.remove(path);
  }

  public observe(path: string, listener: (p: number) => void): void {
    const job = this.active.get(path);
    if (job) {
      job.listeners.add(listener);
      listener(job.percent);
    }
  }

  public receive(adapter: DataAdapter, attachment: MemoAttachment, listener?: (p: number) => void): Promise<void> {
    const { path } = attachment;
    let job = this.active.get(path);
    if (!job) {
      const listeners = new Set<(p: number) => void>();
      const progress = { percent: 0, listeners, promise: Promise.resolve() };
      progress.promise = this.transfer(adapter, attachment, (percent) => {
        progress.percent = percent;
        for (const update of listeners) update(percent);
      }).finally(() => {
        this.active.delete(path);
        for (const update of listeners) update(-1);
      });
      this.active.set(path, progress);
      job = progress;
    }
    if (listener) this.observe(path, listener);
    return job.promise;
  }

  private async transfer(adapter: DataAdapter, attachment: MemoAttachment, report: (p: number) => void): Promise<void> {
    const { original, path, size } = attachment;
    if (!original || !size) throw new Error("缺少原文件信息");
    if ((await adapter.stat(path))?.size === size) return;
    const dir = ".wxbridge-originals";
    if (!await adapter.exists(dir)) {
      try { await adapter.mkdir(dir); } catch (error) { if (!await adapter.exists(dir)) throw error; }
    }
    await excludeFromAndroidGallery(adapter, dir);
    const partial = path + ".part";
    try {
      const legacyBuffer = requireApiVersion("1.12.3") ? undefined : new Uint8Array(size);
      await adapter.writeBinary(partial, new ArrayBuffer(0));
      for (let start = 0; start < size;) {
        const end = Math.min(start + 1024 * 1024, size) - 1;
        const response = await requestUrl({ url: original.url, headers: { Range: `bytes=${start}-${end}` }, throw: false });
        const range = response.headers["content-range"] ?? response.headers["Content-Range"];
        if (response.status !== 206 || range !== `bytes ${start}-${end}/${size}` || response.arrayBuffer.byteLength !== end - start + 1) {
          throw new Error(`原文件分段接收失败（HTTP ${response.status}），请检查 OBbridge 连接并重试`);
        }
        if (requireApiVersion("1.12.3")) await adapter.appendBinary(partial, response.arrayBuffer);
        else legacyBuffer?.set(new Uint8Array(response.arrayBuffer), start);
        start = end + 1;
        report(Math.floor(start * 100 / size));
      }
      if (legacyBuffer) await adapter.writeBinary(partial, legacyBuffer.buffer);
      if ((await adapter.stat(partial))?.size !== size) throw new Error("原文件大小校验失败");
      if (await adapter.exists(path)) await adapter.remove(path);
      await adapter.rename(partial, path);
    } finally {
      if (await adapter.exists(partial)) await adapter.remove(partial);
    }
  }
}
