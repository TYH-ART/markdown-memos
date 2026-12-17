/** Measure outside normal layout so resizing never temporarily collapses the feed. */
export function resizeEditor(textarea: HTMLTextAreaElement): void {
  const mirror = textarea.cloneNode(false) as HTMLTextAreaElement;
  mirror.value = textarea.value;
  mirror.removeAttribute("id");
  mirror.tabIndex = -1;
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, {
    position: "absolute", visibility: "hidden", pointerEvents: "none",
    height: "0px", minHeight: "0px", width: `${textarea.getBoundingClientRect().width}px`,
    top: "0", left: "0", overflow: "hidden",
  });
  textarea.parentElement?.appendChild(mirror);
  const style = textarea.ownerDocument.defaultView!.getComputedStyle(textarea);
  const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
  const height = mirror.scrollHeight + border;
  mirror.remove();
  textarea.style.height = `${Math.ceil(height)}px`;
}

// Match text around the double tap even when Markdown markup is absent in the rendered paragraph.
export function sourceOffset(source: string, text: string, offset: number, ratio: number): number | undefined {
  const target = Math.round(source.length * ratio);
  for (const radius of [32, 12, 5, 2]) {
    const left = Math.max(0, offset - radius);
    const fragment = text.slice(left, offset + radius);
    if (!fragment.trim()) continue;
    let best: number | undefined;
    for (let i = source.indexOf(fragment); i >= 0; i = source.indexOf(fragment, i + 1)) {
      const pos = i + offset - left;
      if (best === undefined || Math.abs(pos - target) < Math.abs(best - target)) best = pos;
    }
    if (best !== undefined) return best;
  }
  return undefined;
}

function tappedOffset(article: HTMLElement, event: MouseEvent, source: string): number | undefined {
  const doc = article.ownerDocument;
  const range = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
  const caret = range ? undefined : doc.caretPositionFromPoint?.(event.clientX, event.clientY);
  const node = range?.startContainer ?? caret?.offsetNode;
  if (!node || node.nodeType !== 3 || !article.contains(node)) return;
  const block = node.parentElement?.closest(".obsidian-memos-card__title, .obsidian-memos-card__content");
  if (!block) return;
  const rect = block.getBoundingClientRect();
  return sourceOffset(source, node.textContent ?? "", range?.startOffset ?? caret?.offset ?? 0, (event.clientY - rect.top) / Math.max(1, rect.height));
}

function caretY(input: HTMLTextAreaElement, offset: number): number {
  const doc = input.ownerDocument;
  const mirror = doc.createElement("div");
  const style = doc.defaultView!.getComputedStyle(input);
  for (const key of ["font", "line-height", "letter-spacing", "word-spacing", "word-break", "tab-size", "text-indent"]) {
    mirror.style.setProperty(key, style.getPropertyValue(key));
  }
  Object.assign(mirror.style, { position: "fixed", visibility: "hidden", top: "0", left: "0",
    whiteSpace: "pre-wrap", overflowWrap: "break-word", boxSizing: "border-box", padding: style.padding,
    width: input.clientWidth + "px" });
  const mark = doc.createElement("span");
  mark.textContent = "\u200b";
  mirror.append(input.value.slice(0, offset), mark, input.value.slice(offset));
  doc.body.appendChild(mirror);
  const y = mark.getBoundingClientRect().top;
  mirror.remove();
  return input.getBoundingClientRect().top + input.clientTop + y - input.scrollTop;
}

export function preserveEditPosition(article: HTMLElement, source: string, event?: MouseEvent): (input: HTMLTextAreaElement) => void {
  const host = article.closest<HTMLElement>(".obsidian-memos-detail-card-host");
  const scroll = article.hasClass("is-reading-mode") ? article : host;
  const top = scroll?.scrollTop ?? 0;
  const offset = event ? tappedOffset(article, event, source) : undefined;
  return input => {
    const pos = offset ?? input.value.length;
    input.setSelectionRange(pos, pos);
    input.focus({ preventScroll: true });
    if (!scroll) return;
    scroll.scrollTop = top;
    const align = (): void => {
      if (!input.isConnected || input.selectionStart !== pos) return;
      scroll.scrollTop = top;
      if (event && offset !== undefined) {
        const delta = caretY(input, pos) - event.clientY;
        if (Math.abs(delta) > 18) scroll.scrollTop += delta;
      }
    };
    align();
    input.ownerDocument.defaultView?.requestAnimationFrame(align);
  };
}
