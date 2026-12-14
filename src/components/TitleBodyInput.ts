import { Notice } from "obsidian";
import { mobileEditingPlatform } from "./MobileEditing";

export function boundedTitle(value: string): [string, string] {
  const encoder = new TextEncoder();
  let bytes = 0, length = 0;
  for (const character of value) {
    bytes += encoder.encode(character).length;
    if (bytes > 252) break;
    length += character.length;
  }
  return [value.slice(0, length), value.slice(length)];
}

/** Share the same single-line title behavior with hardware and mobile keyboards. */
export function bindTitleToBody(title: HTMLInputElement | HTMLTextAreaElement, body: HTMLTextAreaElement): void {
  if (mobileEditingPlatform() === "iphone") {
    title.classList.add("memos-iphone-input");
    body.classList.add("memos-iphone-input");
    // Some keyboard paste actions expose text only at beforeinput.
    title.addEventListener("beforeinput", rawEvent => {
      const event = rawEvent as InputEvent;
      if (event.inputType !== "insertFromPaste" || event.isComposing || !event.cancelable || event.defaultPrevented) return;
      const text = event.dataTransfer?.getData("text/plain") || event.data || "";
      if (pasteMultilineTitle(title, body, text)) event.preventDefault();
    });
  }
  const enforceLimit = (): void => {
    const [kept, overflow] = boundedTitle(title.value);
    if (!overflow) return;
    title.value = kept;
    body.value = overflow + (body.value ? "\n" + body.value : "");
    body.dispatchEvent(new Event("input", { bubbles: true }));
    new Notice("标题超出长度的部分已转入正文");
  };
  title.addEventListener("input", event => {
    if (!(event as InputEvent).isComposing) enforceLimit();
  }, true);
  title.addEventListener("compositionend", () => {
    enforceLimit();
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const moveToBody = (): void => {
    const start = title.selectionStart ?? title.value.length;
    const end = title.selectionEnd ?? start;
    const remainder = title.value.slice(end);
    title.value = title.value.slice(0, start);
    if (remainder) body.value = remainder + (body.value ? `\n${body.value}` : "");
    title.dispatchEvent(new Event("input", { bubbles: true }));
    body.dispatchEvent(new Event("input", { bubbles: true }));
    body.focus();
    body.setSelectionRange(0, 0);
  };
  title.addEventListener("keydown", (rawEvent) => {
    const event = rawEvent as KeyboardEvent;
    if (event.key !== "Enter" || event.isComposing || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    moveToBody();
  });
  title.addEventListener("beforeinput", (rawEvent) => {
    const event = rawEvent as InputEvent;
    if (event.isComposing || !["insertLineBreak", "insertParagraph"].includes(event.inputType)) return;
    event.preventDefault();
    moveToBody();
  });
  title.addEventListener("paste", (rawEvent) => {
    const event = rawEvent as ClipboardEvent;
    if (pasteMultilineTitle(title, body, event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault();
  });
}

export function pasteMultilineTitle(title: HTMLInputElement | HTMLTextAreaElement, body: HTMLTextAreaElement, clipboard: string): boolean {
  const text = clipboard.replace(/\r\n?/g, "\n");
  if (!text.includes("\n")) return false;
  const start = title.selectionStart ?? title.value.length;
  const end = title.selectionEnd ?? start;
  const lines = text.split("\n");
  const first = lines.shift() ?? "";
  const remainder = lines.join("\n") + title.value.slice(end);
  title.value = title.value.slice(0, start) + first;
  body.value = remainder + (body.value ? `\n${body.value}` : "");
  title.dispatchEvent(new Event("input", { bubbles: true }));
  body.dispatchEvent(new Event("input", { bubbles: true }));
  body.focus();
  body.setSelectionRange(remainder.length, remainder.length);
  return true;
}
