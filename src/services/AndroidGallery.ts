import { Platform, type DataAdapter } from "obsidian";

export async function excludeFromAndroidGallery(adapter: DataAdapter, folder: string): Promise<void> {
  if (!Platform?.isAndroidApp || !folder || folder.startsWith("/") || folder.split("/").some(part => !part || part === "." || part === "..")) return;
  const marker = folder + "/.nomedia";
  if (await adapter.exists(folder) && !await adapter.exists(marker)) await adapter.write(marker, "");
}
