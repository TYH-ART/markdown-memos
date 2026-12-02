import type { MemoRecord } from "../types";
import { splitMemoContent } from "../utils";

export function transcriptParagraph(text: string): string {
  const lines = text.trim().split(/\r?\n/).map(line => line.replace(/^\s*\[\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d+)?\]\s*/, "").trim()).filter(Boolean);
  let paragraph = "";
  for (const line of lines) {
    const chinese = /\p{Script=Han}/u.test(paragraph.slice(-1) + line[0]);
    if (paragraph && chinese && /[\p{L}\p{N}]$/u.test(paragraph) && /^[\p{L}\p{N}]/u.test(line)) paragraph += "，";
    else if (paragraph && !chinese && !/[，。！？；：]$/.test(paragraph) && !/^[,.!?;:，。！？；：]/.test(line)) paragraph += " ";
    paragraph += line;
  }
  if (/[\p{L}\p{N}]$/u.test(paragraph)) paragraph += /\p{Script=Han}/u.test(paragraph) ? "。" : ".";
  return paragraph;
}

// Build a mobile reading view without changing the editable, synced Markdown.
export function mobileVideoNote(memo: MemoRecord): { title: string; body: string; cover?: string; poster?: string } | undefined {
  if (memo.source !== "wechat") return;
  if (Array.isArray(memo.frontmatter.wxbridgeVideos) && memo.frontmatter.wxbridgeVideos.length) {
    const parts = splitMemoContent(memo.content.trimStart());
    return { ...parts, body: parts.body.replace(/<!-- wxbridge-transcript:start -->([\s\S]*?)<!-- wxbridge-transcript:end -->/g, (_, text: string) => transcriptParagraph(text)) };
  }
  const videos = memo.attachments.filter(a => a.original && a.mime.startsWith("video/"));
  if (!videos.length) return;
  const blocks = /<!-- wxbridge-media:([\w-]+):start -->([\s\S]*?)<!-- wxbridge-media:\1:end -->/g;
  let title = "";
  const body = memo.content.replace(blocks, (_, _id: string, section: string) => {
    title ||= /^## (.+)$/m.exec(section)?.[1].trim() ?? "";
    const transcript = /^### 转写[^\n]*\n([\s\S]*)/m.exec(section);
    return transcript ? transcriptParagraph(transcript[1]) : "";
  });
  const cover = videos.length === 1 ? /^!\[视频封面\]\(<([^<>\n]+)>\)/m.exec(body)?.[1] : undefined;
  const paragraphs = body.split(/\n\s*\n/).map(p => p.trim().split("\n").filter(line =>
    line !== "#微信" && !line.startsWith("![视频封面](") && !/^<img .*usemap="#wx-/.test(line) &&
    !/^\*\*▶ 视频\*\* · .*\[下载原视频\]/.test(line)).join("\n")).filter(Boolean);
  if (paragraphs.length && (/(?:复制打开|https?:\/\/(?:[^/]+\.)?(?:douyin\.com|bilibili\.com|b23\.tv|youtube\.com|youtu\.be)(?:\/|$))/i.test(paragraphs[0]) || /^(?:微信视频|微信附件|视频已归档。)$/.test(paragraphs[0]))) paragraphs.shift();
  title ||= videos[0].name.replace(/\.[^.]+$/, "");
  const poster = videos.length === 1 ? /<img [^>]*src="(data:image\/jpeg;base64,[A-Za-z0-9+/=]+)" usemap="#wx-/.exec(body)?.[1] : undefined;
  return { title, body: paragraphs.filter(p => p !== title).join("\n\n"), cover, poster };
}
