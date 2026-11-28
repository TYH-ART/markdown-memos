import { Menu, Notice, Platform } from "obsidian";
import { errorMessage, memoClipboardText, splitMemoContent } from "../utils";
import { caretViewportRect, showFloatingMenu } from "./FloatingMenu";
import { pasteMultilineTitle } from "./TitleBodyInput";

export type TextEditingControl = HTMLInputElement | HTMLTextAreaElement;

interface MobileClipboardBridge {
  isPluginAvailable?(name: string): boolean;
  Plugins?: {
    Clipboard?: {
      write(options: { string: string }): Promise<void>;
      read(): Promise<{ value?: string; type?: string }>;
    };
  };
}

function getClipboardBridge(doc?: Document | null): MobileClipboardBridge | undefined {
  const win = (doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined)) as
    (Window & { Capacitor?: MobileClipboardBridge }) | undefined;
  return win?.Capacitor;
}

async function writeClipboardText(text: string, doc?: Document | null): Promise<void> {
  const bridge = getClipboardBridge(doc);
  try {
    if (bridge?.Plugins?.Clipboard && (bridge.isPluginAvailable?.("Clipboard") ?? true)) {
      await bridge.Plugins.Clipboard.write({ string: text });
      return;
    }
  } catch { /* Fall through to the WebView clipboard API. */ }
  await navigator.clipboard.writeText(text);
}

function readClipboardText(doc?: Document | null): Promise<string> {
  const bridge = getClipboardBridge(doc);
  if (bridge?.Plugins?.Clipboard && (bridge.isPluginAvailable?.("Clipboard") ?? true)) {
    return bridge.Plugins.Clipboard.read()
      .then((result) => (typeof result?.value === "string" ? result.value : navigator.clipboard.readText()))
      .catch(() => navigator.clipboard.readText());
  }
  return navigator.clipboard.readText();
}

export function openReadingCopyMenu(container: HTMLElement, event: MouseEvent, content?: string): boolean {
  if (content !== undefined) {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    addCopyItem(menu, splitMemoContent(content).body, "复制", container.ownerDocument);
    addCopyItem(menu, memoClipboardText(content), "复制所有", container.ownerDocument);
    menu.showAtMouseEvent(event);
    return true;
  }
  const selection = container.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || !container.contains(selection.anchorNode)
      || !container.contains(selection.focusNode)) return false;
  const text = selection.toString();
  event.preventDefault();
  event.stopPropagation();
  const menu = new Menu();
  addCopyItem(menu, text, "复制", container.ownerDocument);
  menu.showAtMouseEvent(event);
  return true;
}

function addCopyItem(menu: Menu, text: string, label = "复制", doc?: Document | null): void {
  menu.addItem((item) => item.setTitle(label).setIcon("copy").setDisabled(!text.length).onClick(async () => {
    try {
      await writeClipboardText(text, doc);
    } catch (error) {
      new Notice(`复制失败：${errorMessage(error)}`);
    }
  }));
}

function isMobileEditingControl(control: TextEditingControl): boolean {
  if (Platform?.isMobile) return true;
  const closest = (control as Element & { closest?: (selector: string) => Element | null }).closest;
  return typeof closest === "function" && Boolean(closest.call(control, ".is-mobile"));
}

export function openTextEditingMenu(control: TextEditingControl, event: MouseEvent, bodyForTitle?: HTMLTextAreaElement): void {
  event.preventDefault();
  event.stopPropagation();
  const start = control.selectionStart ?? 0;
  const end = control.selectionEnd ?? start;
  const hasSelection = end > start;
  const selected = control.value.slice(start, end);
  control.classList.add("has-memo-edit-menu");

  const cleanup = (): void => {
    control.classList.remove("has-memo-edit-menu");
    if (control.isConnected) control.focus({ preventScroll: true });
  };

  if (isMobileEditingControl(control) && control.ownerDocument?.body) {
    const caret = caretViewportRect(control, end);
    const rect = typeof control.getBoundingClientRect === "function" ? control.getBoundingClientRect() : undefined;
    // Match WeChat's input popover: anchored slightly right and directly below the caret bar.
    const anchor = caret
      ? { x: caret.x + 6, top: caret.top, bottom: caret.bottom }
      : {
        x: Number.isFinite(event.clientX) && event.clientX > 0 ? event.clientX + 6 : (rect ? rect.left + 16 : 24),
        top: Number.isFinite(event.clientY) && event.clientY > 0 ? event.clientY - 10 : (rect ? rect.top : 24),
        bottom: Number.isFinite(event.clientY) && event.clientY > 0 ? event.clientY + 10 : (rect ? rect.bottom : 48),
      };
    showFloatingMenu(control.ownerDocument, anchor, [
      {
        title: "复制",
        icon: "copy",
        disabled: !selected.length,
        onClick: () => void copySelection(selected, control.ownerDocument),
      },
      {
        title: "粘贴",
        icon: "clipboard-paste",
        onClick: () => void pasteSelection(control, start, end, bodyForTitle),
      },
      {
        title: "剪切",
        icon: "scissors",
        disabled: !hasSelection,
        onClick: () => void cutSelection(control, start, end),
      },
    ], {
      layout: "column",
      placement: "below",
      keepFocus: true,
      onHide: cleanup,
    });
    return;
  }

  const menu = new Menu();
  menu.onHide(cleanup);
  addCopyItem(menu, selected, "复制", control.ownerDocument);
  menu.addItem((item) => item.setTitle("粘贴").setIcon("clipboard-paste").onClick(() => void pasteSelection(control, start, end, bodyForTitle)));
  menu.addItem((item) => item.setTitle("剪切").setIcon("scissors").setDisabled(!hasSelection).onClick(() => void cutSelection(control, start, end)));
  menu.showAtMouseEvent(event);
}

async function copySelection(text: string, doc?: Document | null): Promise<void> {
  if (!text.length) return;
  try {
    await writeClipboardText(text, doc);
  } catch (error) {
    new Notice(`复制失败：${errorMessage(error)}`);
  }
}

async function pasteSelection(control: TextEditingControl, start: number, end: number, bodyForTitle?: HTMLTextAreaElement): Promise<void> {
  try {
    const text = await readClipboardText(control.ownerDocument);
    control.setSelectionRange(start, end);
    if (bodyForTitle && pasteMultilineTitle(control, bodyForTitle, text)) return;
    control.setRangeText(text, start, end, "end");
    control.dispatchEvent(new Event("input"));
    control.focus();
  } catch (error) {
    new Notice(`粘贴失败：${errorMessage(error)}`);
  }
}

async function cutSelection(control: TextEditingControl, initialStart?: number, initialEnd?: number): Promise<void> {
  const start = initialStart ?? control.selectionStart ?? 0;
  const end = initialEnd ?? control.selectionEnd ?? start;
  if (end <= start) return;
  try {
    await writeClipboardText(control.value.slice(start, end), control.ownerDocument);
    control.setRangeText("", start, end, "end");
    control.dispatchEvent(new Event("input"));
    control.focus();
  } catch (error) {
    new Notice(`剪切失败：${errorMessage(error)}`);
  }
}
