import type { TFile } from "obsidian";

export interface ObsidianMemosSettings {
  memoFolder: string;
  attachmentFolder: string;
  listPanePosition: "left" | "right";
  listPaneCollapsed: boolean;
  listPaneWidth: number;
  defaultMemoType: MemoType;
  selectedFilter: MemoFilter;
  selectedTag: string | null;
  memoNotebooks: MemoNotebook[];
  activeMemoNotebookId: string;
  notebooksUpdatedAt?: number;
  composerTags: string[];
  sidebarMemoOrder?: string[];
  pinnedMemoOrder?: string[];
  manualMemoOrder?: string[];
}

export interface MemoNotebook {
  id: string;
  name: string;
  private: boolean;
  passwordHash?: string;
  pinned?: boolean;
}

export type MemoType = "note" | "task";

export type MemoFilter = "all" | "note" | "task-open" | "task-completed" | "archived";

export interface MemoAttachment {
  path: string;
  name: string;
  mime: string;
  size?: number;
  managed: boolean;
  poster?: string;
  /** Resolved device-local copy of a synced attachment. Never serialized. */
  localPath?: string;
  original?: { token: string; url: string };
}

export interface CreateMemoOptions {
  type?: MemoType;
  notebookId?: string;
  allowEmpty?: boolean;
}

export interface MemoFrontmatter {
  [key: string]: unknown;
  created?: unknown;
  modified?: unknown;
  pinned?: unknown;
  source?: unknown;
}

export interface MemoRecord {
  file: TFile;
  content: string;
  created: Date;
  modified: Date;
  pinned: boolean;
  source?: string;
  tags: string[];
  type: MemoType;
  completed: boolean;
  completedAt?: Date;
  archived: boolean;
  notebookId: string;
  trashedAt?: Date;
  attachments: MemoAttachment[];
  frontmatter: MemoFrontmatter;
}
