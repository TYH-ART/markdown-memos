import type { App } from "obsidian";
import type { BridgeVideo } from "./WxBridgeVideo";

interface DownloadSession {
  path: string;
  size?: number;
  tempDir?: string;
  downloadedChunks?: Set<number>;
  chunks?: Map<number, ArrayBuffer>;
}

interface SyncClient {
  fileDownloadSessions?: Map<string, DownloadSession>;
}

type SyncApp = App & {
  plugins?: { plugins?: Record<string, SyncClient | undefined> };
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

export function localVideoKey(video: BridgeVideo): string {
  return "markdown-memos-offloaded-" + video.token;
}
