![A paper boat carrying a new leaf across a mountain lake](https://raw.githubusercontent.com/TYH-ART/markdown-memos/main/docs/memoleaf.png)

<h1 align="center">MemoLeaf</h1>

<p align="center"><strong>One memo, one Markdown file.</strong><br>
Capture a thought on your phone. Pick it up on your desktop.</p>

<p align="center">
  <a href="https://obsidian.md/plugins?id=markdown-memos">Install in Obsidian</a> ·
  <a href="https://github.com/TYH-ART/markdown-memos/releases/latest">Download</a> ·
  <a href="https://github.com/TYH-ART/markdown-memos/blob/main/docs/OBbridge.md">Setup guide</a> ·
  <a href="https://github.com/TYH-ART/wxbridge">OBbridge</a> ·
  <a href="https://github.com/TYH-ART/markdown-memos/releases">Changelog</a> ·
  <a href="https://github.com/TYH-ART/markdown-memos/issues">Feedback</a>
</p>

Snap a photo of the whiteboard, add a task for Friday, and find both next week by searching for the project name. MemoLeaf brings notes, tasks, and attachments together in a searchable timeline inside Obsidian. Each card is a Markdown file you can open, edit, and keep even if you remove the plugin.

**Free and open source** · Obsidian 1.8.7+ · Windows, macOS, iPhone, and Android

> Already using **Markdown Memos**? Update in place. The name has changed to MemoLeaf. Your notes, settings, and plugin ID stay the same.

## Write your first memo

1. Open **Settings → Community plugins → Browse**, search for **MemoLeaf**, then install and enable it. If the old name still appears, search for **Markdown Memos**.
2. Select the book icon in the ribbon or run **Open memos view** from the command palette.
3. Type “Send the revised quote on Friday #work” in the composer. Select the checklist icon to make it a task and **+** to attach the quote.
4. Select **NOTE** or press **Ctrl + Enter** on Windows or **Cmd + Enter** on Mac. Later, select `#work` to find the task and check it off.

## Work with your timeline

| What you want to do | How it works |
| --- | --- |
| Capture an idea | Type in the composer, paste a screenshot, or pick a tag with **#**. Customize the three suggested tags in settings. |
| Organize a project | Group related memos in a notebook, pin key decisions, and move cards between notebooks. On desktop, resize the list, collapse it, or move it to either side. |
| Return to a passage | Search for a phrase or filter by tag. Double-click or double-tap the text to edit it in place. Changes save automatically. |
| Review photos | Open a thumbnail and use the arrows to browse the other photos in that memo. On mobile, long-press to save or share. |
| Keep files together | Import files from your device or link files already in your vault. Right-click or long-press an attachment for available actions. |
| Recover a memo | Restore a deleted card from the trash before you empty it. |

## Use MemoLeaf with your own services

Local capture works offline without an account. Add a service when you want to share a vault across devices or save messages from WeChat.

| Component | What it does | Where it runs |
| --- | --- | --- |
| [MemoLeaf](https://github.com/TYH-ART/markdown-memos) | Writes Markdown files and displays them in a timeline. | Obsidian on desktop and mobile |
| [Fast Note Sync](https://github.com/haierkeys/fast-note-sync-service) | Syncs the vault, including notes, notebook metadata, and attachments, through [connected clients](https://github.com/haierkeys/obsidian-fast-note-sync). | Your server and each device |
| [OBbridge](https://github.com/TYH-ART/wxbridge) | Saves WeChat messages and shared media to a local copy of the vault. | Your server or an always-on computer |

Suppose a colleague sends meeting notes in WeChat. Forward the message to your connected account. OBbridge writes it to the vault on your server. Once your vault syncs, open MemoLeaf on your phone, tag the note, and turn the next step into a task.

**[Set up OBbridge and connect your vault →](https://github.com/TYH-ART/markdown-memos/blob/main/docs/OBbridge.md)**

### Photos, videos, and shared links

With media processing enabled, OBbridge can archive supported public posts and video links. Configure a transcription engine or summary model on the host to add text to the original memo.

For supported video links, the cover and duration can arrive first. Tap **↓** to request the video. The card shows the amount received and displays a percentage once the total size is known.

To free space, right-click or long-press a received OBbridge video and choose the option to return it to its cover. MemoLeaf checks the remote copy through Fast Note Sync before removing the local original, matching chunks, and playback cache. If the sync token lacks file read access, the cover still resets and the original stays on the device. Tap the cover to play the retained copy or download a verified offloaded video again.

> Local video cleanup requires a compatible, connected Fast Note Sync client. When MemoLeaf detects a Syncthing marker, it adds video-specific rules to the local `.stignore`. Back up important videos and avoid cleanup if another sync tool could propagate deletions.

## Storage and privacy

- **Files.** Memos live in `Memos/` by default, imported attachments in `Memos/_attachments/`, and notebook metadata in `Memos/_notebooks.md`. Choose dedicated folders in settings.
- **Private notebooks.** A password limits access within MemoLeaf. The files remain readable on disk.
- **Network access.** Optional sync, remote downloads, WeChat capture, and model processing use the services you configure. Check your provider's data policy before sending sensitive content.

## Installation and updates

| Source | Instructions |
| --- | --- |
| [Obsidian Community Plugins](https://obsidian.md/plugins?id=markdown-memos) | Install or update MemoLeaf in Obsidian. |
| [GitHub Releases](https://github.com/TYH-ART/markdown-memos/releases/latest) | Place `main.js`, `manifest.json`, and `styles.css` in `.obsidian/plugins/markdown-memos/` inside your vault. Keep `data.json` when updating, then reload the plugin. |

## Development and license

Run `npm ci` to install dependencies and `npm run dev` to watch for changes. Before submitting a change, run `npm run check`, `npm run lint`, `npm test`, and `npm run build`.

Inspired by [Memos](https://github.com/usememos/memos). Released under the [MIT license](https://github.com/TYH-ART/markdown-memos/blob/main/LICENSE).

[Source code](https://github.com/TYH-ART/markdown-memos) · [Release notes](https://github.com/TYH-ART/markdown-memos/releases) · [Report an issue](https://github.com/TYH-ART/markdown-memos/issues)
