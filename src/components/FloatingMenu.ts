import { setIcon } from "obsidian";

export interface FloatingMenuItem {
  title: string;
  icon: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

export interface FloatingMenuAnchor {
  /** Horizontal anchor (viewport px). */
  x: number;
  /** Top of the anchored line / element (viewport px). */
  top: number;
  /** Bottom of the anchored line / element (viewport px). */
  bottom: number;
}

export interface FloatingMenuOptions {
  /** "row" renders a horizontal bar; "column" renders a vertical Obsidian/WeChat-style menu. */
  layout: "row" | "column";
  /** Preferred side relative to the anchor. Defaults to "below". */
  placement?: "above" | "below";
  onHide?: () => void;
  /** Keep focus in the editor when tapping menu items so the mobile keyboard stays open. */
  keepFocus?: boolean;
}

let activeClose: (() => void) | undefined;

/**
 * A sleek Obsidian-styled popover used on mobile, where Obsidian's built-in Menu
 * always renders as a bottom sheet. Positioned right beside the caret or pressed row.
 */
export function showFloatingMenu(
  doc: Document,
  anchor: FloatingMenuAnchor,
  items: FloatingMenuItem[],
  options: FloatingMenuOptions,
): () => void {
  activeClose?.();
  const win = doc.defaultView ?? window;
  const controller = new AbortController();
  const signal = controller.signal;
  const overlay = doc.body.createDiv({ cls: "memos-floating-overlay" });
  const menu = overlay.createDiv({ cls: `memos-floating-menu is-${options.layout}`, attr: { role: "menu" } });
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    controller.abort();
    overlay.remove();
    if (activeClose === close) activeClose = undefined;
    options.onHide?.();
  };
  for (const entry of items) {
    const button = menu.createEl("button", {
      cls: `clickable-icon memos-floating-menu__item${entry.danger ? " is-danger" : ""}`,
      attr: { type: "button", role: "menuitem" },
    });
    setIcon(button.createSpan({ cls: "memos-floating-menu__icon", attr: { "aria-hidden": "true" } }), entry.icon);
    button.createSpan({ cls: "memos-floating-menu__label", text: entry.title });
    button.disabled = entry.disabled === true;
    if (options.keepFocus) {
      // Prevent the editor from losing focus (and the mobile keyboard from closing).
      button.addEventListener("pointerdown", (event) => event.preventDefault(), { signal });
      button.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
    }
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (button.disabled) return;
      close();
      entry.onClick();
    }, { signal });
  }

  const margin = 8;
  const width = menu.offsetWidth || (options.layout === "row" ? 168 : 152);
  const height = menu.offsetHeight || (options.layout === "row" ? 40 : 124);
  const viewportLeft = win.visualViewport?.offsetLeft ?? 0;
  const viewportTop = win.visualViewport?.offsetTop ?? 0;
  const viewportWidth = win.visualViewport?.width ?? win.innerWidth;
  const viewportHeight = win.visualViewport?.height ?? win.innerHeight;

  const rawLeft = options.layout === "row" ? anchor.x - width / 2 : anchor.x;
  const left = Math.max(viewportLeft + margin, Math.min(rawLeft, viewportLeft + viewportWidth - width - margin));
  const preferAbove = (options.placement ?? "below") === "above";
  const aboveTop = anchor.top - height - 6;
  const belowTop = anchor.bottom + 6;
  let top: number;
  if (preferAbove) {
    top = aboveTop >= viewportTop + margin ? aboveTop : belowTop;
  } else {
    top = belowTop + height <= viewportTop + viewportHeight - margin ? belowTop : aboveTop;
  }
  top = Math.max(viewportTop + margin, Math.min(top, viewportTop + viewportHeight - height - margin));
  menu.setCssStyles({ left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });

  // Defer outside-tap handling so the gesture that opened the menu does not close it.
  win.setTimeout(() => {
    if (closed) return;
    doc.addEventListener("pointerdown", (event) => {
      if (!menu.contains(event.target as Node)) close();
    }, { signal, capture: true });
  }, 0);
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  }, { signal });
  doc.addEventListener("scroll", (event) => {
    if (!menu.contains(event.target as Node)) close();
  }, { signal, capture: true });
  win.addEventListener("resize", close, { signal });
  activeClose = close;
  return close;
}

const mirroredProperties = [
  "direction", "boxSizing", "width", "overflowX", "overflowY",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "fontStyle", "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontSizeAdjust", "lineHeight", "fontFamily",
  "textAlign", "textTransform", "textIndent", "textDecoration", "letterSpacing", "wordSpacing", "tabSize",
] as const;

/** Viewport coordinates of the caret (the vertical bar) inside an input or textarea. */
export function caretViewportRect(control: HTMLInputElement | HTMLTextAreaElement, position: number): FloatingMenuAnchor | undefined {
  const doc = control.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || typeof win.getComputedStyle !== "function") return undefined;
  const style = win.getComputedStyle(control);
  const mirror = doc.body.createDiv();
  const isInput = control.tagName === "INPUT";
  for (const property of mirroredProperties) {
    mirror.style[property] = style[property];
  }
  mirror.setCssStyles({
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
    height: isInput ? style.height : "auto",
    whiteSpace: isInput ? "pre" : "pre-wrap",
    overflowWrap: isInput ? "normal" : "break-word",
    wordBreak: style.wordBreak,
  });
  const clampedPosition = Math.max(0, Math.min(position, control.value.length));
  mirror.textContent = control.value.slice(0, clampedPosition);
  // Use a zero-width marker right at the caret so trailing words cannot wrap it to the next line.
  const marker = mirror.createSpan({ text: "\u200B" });
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 14) * 1.4;
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const markerLeft = marker.offsetLeft;
  const markerTop = marker.offsetTop;
  mirror.remove();

  const rect = control.getBoundingClientRect();
  const x = rect.left + borderLeft + markerLeft - control.scrollLeft;
  const rawTop = isInput
    ? rect.top + Math.max(0, (rect.height - lineHeight) / 2)
    : rect.top + borderTop + markerTop - control.scrollTop;
  const clampedTop = Math.max(rect.top, Math.min(rawTop, Math.max(rect.top, rect.bottom - lineHeight)));
  return {
    x: Math.max(rect.left + 4, Math.min(x, rect.right - 4)),
    top: clampedTop,
    bottom: clampedTop + lineHeight,
  };
}
