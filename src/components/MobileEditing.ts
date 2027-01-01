import { Platform } from "obsidian";

// A mobile layout can also be the desktop emulator. Only change native phones.
export function isPhoneEditor(): boolean {
  return Boolean(Platform?.isAndroidApp || (Platform?.isIosApp && !Platform.isTablet));
}

export function mobilePasteImages(data: DataTransfer | null): File[] {
  // Rich text may include an image representation. Keep the user's text.
  if (!data || data.getData("text/plain")) return [];
  const image = (file: File | null): file is File =>
    !!file && file.size > 0 && file.type.startsWith("image/");
  const files = Array.from(data.files ?? []).filter(image);
  if (files.length) return files;
  return Array.from(data.items ?? [])
    .filter(item => item.kind === "file")
    .map(item => item.getAsFile())
    .filter(image);
}
