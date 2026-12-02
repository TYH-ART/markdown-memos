import { Notice, Platform, Plugin, TAbstractFile } from "obsidian";
import { MemoRepository } from "./services/MemoRepository";
import { AttachmentService } from "./services/AttachmentService";
import { ObsidianMemosSettingTab } from "./settings";
import type { MemoNotebook, MemoRecord, ObsidianMemosSettings } from "./types";
import { DEFAULT_MEMO_FOLDER, errorMessage, isPathInsideFolder, normalizeMemoFolder } from "./utils";
import { MEMOS_VIEW_TYPE, MemosView } from "./views/MemosView";

const DEFAULT_SETTINGS: ObsidianMemosSettings = {
  memoFolder: DEFAULT_MEMO_FOLDER,
  attachmentFolder: "",
  listPanePosition: "left",
  listPaneCollapsed: false,
  listPaneWidth: 300,
  defaultMemoType: "note",
  selectedFilter: "all",
  selectedTag: null,
  memoNotebooks: [
    { id: "default", name: "备忘录 1", private: false },
    { id: "private", name: "私密备忘录", private: true },
  ],
  activeMemoNotebookId: "default",
  composerTags: [],
};

export default class ObsidianMemosPlugin extends Plugin {
  public override settings: ObsidianMemosSettings = DEFAULT_SETTINGS;
  public repository!: MemoRepository;
  public attachmentService!: AttachmentService;
  private refreshTimer?: number;

  public override async onload(): Promise<void> {
    await this.loadSettings();
    this.repository = new MemoRepository(this.app, () => this.settings, () => this.saveSettings());
    this.attachmentService = new AttachmentService(this.app, this.repository, () => this.settings);

    this.registerView(MEMOS_VIEW_TYPE, (leaf) => new MemosView(leaf, this));
    // `book-open` is part of Obsidian's stable built-in icon set and remains visible
    // across desktop/mobile icon registries (unlike some newer Lucide aliases).
    this.addRibbonIcon("book-open", "打开 Markdown Memos", () => void this.openMemosView());
    this.addCommand({
      id: "open-memos-view",
      name: "Open memos view",
      callback: () => void this.openMemosView(),
    });
    this.addSettingTab(new ObsidianMemosSettingTab(this.app, this));

    if (Platform?.isAndroidApp) {
      const protect = (): void => { void this.attachmentService.protectAndroidMediaFolders().catch(error => {
        new Notice(`附件目录的相册排除设置失败：${errorMessage(error)}`);
      }); };
      this.app.workspace.onLayoutReady(protect);
      this.registerEvent(this.app.vault.on("create", file => {
        if (this.attachmentService.mediaFolders.includes(file.path)) protect();
      }));
    }
    this.registerEvent(this.app.vault.on("create", (file) => this.handleVaultChange(file)));
    this.registerEvent(this.app.vault.on("modify", (file) => this.handleVaultChange(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.handleVaultChange(file)));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (this.isRelevantPath(oldPath) || this.isRelevantFile(file)) {
          this.scheduleViewRefresh();
        }
      }),
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (this.isRelevantFile(file)) {
          this.scheduleViewRefresh();
        }
      }),
    );
    this.app.workspace.onLayoutReady(() => {
      void this.syncNotebooksFromVault().then((changed) => {
        if (changed) this.scheduleViewRefresh();
      });
    });
  }

  public override onunload(): void {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
    }
  }

  public async openMemosView(): Promise<void> {
    try {
      const existing = this.app.workspace.getLeavesOfType(MEMOS_VIEW_TYPE)[0];
      if (existing) {
        this.app.workspace.setActiveLeaf(existing, { focus: true });
        return;
      }

      const leaf = this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: MEMOS_VIEW_TYPE, active: true });
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } catch (error) {
      console.error("[Markdown Memos] 打开 View 失败。", error);
      new Notice(`打开 Markdown Memos 失败：${errorMessage(error)}`);
    }
  }

  public scheduleViewRefresh(): void {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = undefined;
      for (const leaf of this.app.workspace.getLeavesOfType(MEMOS_VIEW_TYPE)) {
        if (leaf.view instanceof MemosView) {
          void leaf.view.refresh();
        }
      }
    }, 80);
  }

  public async saveSettings(): Promise<void> {
    this.settings.memoFolder = normalizeMemoFolder(this.settings.memoFolder);
    await this.saveData(this.settings);
  }

  public async persistNotebooksToVault(): Promise<void> {
    this.settings.notebooksUpdatedAt = Date.now();
    await this.saveSettings();
    try {
      await this.repository.writeSyncedNotebooks(this.settings.memoNotebooks, this.settings.notebooksUpdatedAt);
    } catch (error) {
      console.warn("[Markdown Memos] 写入备忘录同步索引失败。", error);
    }
  }

  public async syncNotebooksFromVault(memos?: MemoRecord[]): Promise<boolean> {
    let changed = false;
    const synced = await this.repository.readSyncedNotebooks();
    const localUpdatedAt = typeof this.settings.notebooksUpdatedAt === "number" ? this.settings.notebooksUpdatedAt : 0;

    if (synced) {
      const normalizedSynced = normalizeNotebooks(synced.notebooks);
      const syncedKey = serializeNotebookList(normalizedSynced);
      const localKey = serializeNotebookList(this.settings.memoNotebooks);
      if (synced.updatedAt > localUpdatedAt || (localUpdatedAt === 0 && isDefaultNotebookList(this.settings.memoNotebooks))) {
        if (syncedKey !== localKey || this.settings.notebooksUpdatedAt !== synced.updatedAt) {
          this.settings.memoNotebooks = normalizedSynced;
          this.settings.notebooksUpdatedAt = synced.updatedAt;
          changed = true;
        }
      } else if (localUpdatedAt > synced.updatedAt && syncedKey !== localKey) {
        try {
          await this.repository.writeSyncedNotebooks(this.settings.memoNotebooks, localUpdatedAt);
        } catch (error) {
          console.warn("[Markdown Memos] 更新备忘录同步索引失败。", error);
        }
      }
    } else if (!isDefaultNotebookList(this.settings.memoNotebooks) || (memos && memos.length > 0)) {
      const timestamp = localUpdatedAt || Date.now();
      if (!localUpdatedAt) {
        this.settings.notebooksUpdatedAt = timestamp;
        await this.saveSettings();
      }
      try {
        await this.repository.writeSyncedNotebooks(this.settings.memoNotebooks, timestamp);
      } catch (error) {
        console.warn("[Markdown Memos] 初始化备忘录同步索引失败。", error);
      }
    }

    if (memos) {
      const knownIds = new Set(this.settings.memoNotebooks.map((book) => book.id));
      let addedCount = 0;
      for (const memo of memos) {
        // Ignore trashed memos so previously deleted notebooks are never recreated.
        if (!memo.notebookId || memo.trashedAt || knownIds.has(memo.notebookId)) continue;
        knownIds.add(memo.notebookId);
        addedCount += 1;
        this.settings.memoNotebooks.push({
          id: memo.notebookId,
          name: addedCount === 1 ? "同步的备忘录" : `同步的备忘录 ${addedCount}`,
          private: false,
          pinned: false,
        });
        changed = true;
      }
    }

    if (!this.settings.memoNotebooks.some((book) => book.id === this.settings.activeMemoNotebookId)) {
      this.settings.activeMemoNotebookId = this.settings.memoNotebooks[0]?.id ?? "default";
      changed = true;
    }

    if (changed) {
      await this.saveSettings();
    }
    return changed;
  }

  private async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<ObsidianMemosSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(saved ?? {}),
      memoFolder: normalizeMemoFolder(saved?.memoFolder ?? DEFAULT_MEMO_FOLDER),
      attachmentFolder: typeof saved?.attachmentFolder === "string" ? saved.attachmentFolder.trim() : "",
      listPanePosition: saved?.listPanePosition === "left" ? "left" : "right",
      listPaneCollapsed: saved?.listPaneCollapsed === true,
      listPaneWidth: clampListPaneWidth(saved?.listPaneWidth),
      defaultMemoType: saved?.defaultMemoType === "task" ? "task" : "note",
      selectedFilter: isMemoFilter(saved?.selectedFilter) ? saved.selectedFilter : "all",
      selectedTag: typeof saved?.selectedTag === "string" && saved.selectedTag ? saved.selectedTag : null,
      memoNotebooks: normalizeNotebooks(saved?.memoNotebooks),
      activeMemoNotebookId: typeof saved?.activeMemoNotebookId === "string" && saved.activeMemoNotebookId
        ? saved.activeMemoNotebookId
        : "default",
      composerTags: normalizeComposerTags(saved?.composerTags),
      manualMemoOrder: Array.isArray(saved?.manualMemoOrder) ? saved.manualMemoOrder.filter((path): path is string => typeof path === "string") : [],
    };
    if (!this.settings.memoNotebooks.some((notebook) => notebook.id === this.settings.activeMemoNotebookId)) {
      this.settings.activeMemoNotebookId = this.settings.memoNotebooks[0]?.id ?? "default";
    }
  }

  private handleVaultChange(file: TAbstractFile): void {
    if (this.isRelevantFile(file)) {
      this.scheduleViewRefresh();
    }
  }

  private isRelevantFile(file: TAbstractFile): boolean {
    return this.isRelevantPath(file.path);
  }

  private isRelevantPath(path: string): boolean {
    if (isPathInsideFolder(path, this.settings.memoFolder)) return true;
    return this.attachmentService ? isPathInsideFolder(path, this.attachmentService.folder) : false;
  }
}

function serializeNotebookList(notebooks: MemoNotebook[]): string {
  return JSON.stringify(notebooks.map((book) => ({
    id: book.id,
    name: book.name,
    private: book.private === true,
    passwordHash: book.passwordHash ?? "",
    pinned: book.pinned === true,
  })));
}

function isDefaultNotebookList(notebooks: MemoNotebook[]): boolean {
  if (notebooks.length !== 2) return false;
  const [first, second] = notebooks;
  return first?.id === "default" && first.name === "备忘录 1" && !first.private && !first.pinned
    && second?.id === "private" && second.name === "私密备忘录" && second.private && !second.passwordHash && !second.pinned;
}

function normalizeComposerTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 3).map((item) => typeof item === "string" ? item.trim() : "").filter(Boolean);
}

function normalizeNotebooks(value: unknown): ObsidianMemosSettings["memoNotebooks"] {
  if (!Array.isArray(value)) return DEFAULT_SETTINGS.memoNotebooks.map((item) => ({ ...item }));
  const notebooks = value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.id !== "string" || !candidate.id || typeof candidate.name !== "string" || !candidate.name.trim()) return [];
    return [{
      id: candidate.id,
      name: candidate.name.trim(),
      private: candidate.private === true,
      passwordHash: typeof candidate.passwordHash === "string" && candidate.passwordHash ? candidate.passwordHash : undefined,
      pinned: candidate.pinned === true,
    }];
  });
  if (!notebooks.some((item) => item.id === "default")) notebooks.unshift({ id: "default", name: "备忘录 1", private: false, passwordHash: undefined, pinned: false });
  if (!notebooks.some((item) => item.id === "private")) notebooks.push({ id: "private", name: "私密备忘录", private: true, passwordHash: undefined, pinned: false });
  return notebooks;
}

function isMemoFilter(value: unknown): value is ObsidianMemosSettings["selectedFilter"] {
  return value === "all" || value === "note" || value === "task-open" || value === "task-completed" || value === "archived";
}

function clampListPaneWidth(value: unknown): number {
  const width = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_SETTINGS.listPaneWidth;
  return Math.min(420, Math.max(240, Math.round(width)));
}
