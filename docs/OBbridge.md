# Connect OBbridge to MemoLeaf

[MemoLeaf](../README.md) · [OBbridge source](https://github.com/TYH-ART/wxbridge) · [Sample configuration](https://github.com/TYH-ART/wxbridge/blob/main/.env.example) · [Fast Note Sync server](https://github.com/haierkeys/fast-note-sync-service)

OBbridge runs on a server or always-on computer. It receives WeChat messages and writes Markdown files to a local copy of your vault. A sync service carries those files to the devices where you use MemoLeaf. You can skip both services for local capture.

## 1. Connect the vault

If you already sync your vault, start by checking that the host can see a test memo and its photo. Create a second test memo on the host and check that it reaches your phone. On a single machine, mount the vault directly.

| Content | Example host path | Container path | MemoLeaf setting |
| --- | --- | --- | --- |
| Vault | `/srv/vault` | `/vault` | Open the local copy on each device |
| Memos | `/srv/vault/Memos` | `/vault/Memos` | `Memos` |
| Attachments | `/srv/vault/Memos/_attachments` | `/vault/Memos/_attachments` | `Memos/_attachments` |

For self-hosted sync, follow the [Fast Note Sync server guide](https://github.com/haierkeys/fast-note-sync-service) and connect the [clients](https://github.com/haierkeys/obsidian-fast-note-sync) to the same remote vault. OBbridge needs a writable local directory containing the actual Markdown files. Keep the sync server database separate.

## 2. Run OBbridge on the host

This example uses Linux, Git, and Docker Compose. Existing deployments can keep their directories and sign-in state. The repository URL, Compose service name, and `WXBRIDGE_*` configuration keys remain unchanged.

```sh
git clone https://github.com/TYH-ART/wxbridge.git
cd wxbridge
cp .env.example .env
```

Edit `.env` and replace the paths and sender ID below. Give the container's `node` user access to these directories. Keep account state, archived originals, and model data outside the synced vault.

```dotenv
OBSIDIAN_MEMO_ENABLED=true
OBSIDIAN_VAULT_HOST_PATH=/srv/vault
OBSIDIAN_MEMOS_DIR=Memos
OBSIDIAN_MEMOS_ATTACHMENTS_DIR=Memos/_attachments
OBSIDIAN_MEMO_DISCOVERY=false
OBSIDIAN_MEMO_ALLOWED_SENDERS=YOUR_SENDER_ID
CODEXBRIDGE_STATE_HOST_PATH=/srv/obbridge/state
WXBRIDGE_VIDEO_HOST_PATH=/srv/obbridge/videos
WXBRIDGE_AI_HOST_PATH=/srv/obbridge/ai
```

Restrict incoming messages to trusted sender IDs. If you need discovery, use it briefly in a controlled test environment. An empty allowlist with `OBSIDIAN_MEMO_DISCOVERY=true` lets other senders write to the vault. Set the allowlist, disable discovery, and recreate the container before normal use. Keep credentials, QR codes, state files, and private download links out of shared notes and public repositories.

```sh
docker compose build
docker compose run --rm wxbridge node dist/src/cli.js weixin login
docker compose up -d
docker compose logs --tail=50 wxbridge
```

Scan the sign-in code when prompted. Send “Organize interview notes #interviews” to the connected account. Look for a new Markdown file in the host's `Memos/` directory, then search for “interviews” in MemoLeaf on your phone.

## 3. Receive an archived video

1. Tap **↓** on a video cover. The request travels through `Memos/_wxbridge_requests/` to the host. OBbridge publishes the original in the attachment directory and updates the memo. Videos over 20 MiB also get 4 MiB verification chunks.
2. Allow the vault to sync. The cover counts completed files and in-flight chunks reported by Fast Note Sync 2.4, and shows a percentage once the total is available. Before the first byte arrives, it shows the wait time and offers a retry after one minute. Host-side processing is outside this count. MemoLeaf checks and combines the chunks when they arrive.
3. To free space, right-click or long-press the received video and select the option to return it to its cover. MemoLeaf checks remote file metadata and downloads the original or a sample chunk for verification before removing local copies. If the token lacks file read access (code 315), MemoLeaf restores the cover and retains the synced files. Only an identical private playback cache can be removed in that case. Tap the cover to reuse the local original or receive an offloaded video through Fast Note Sync.

Keep the host archive and an independent backup. Cleanup depends on a compatible online Fast Note Sync client. If the vault root contains `.stfolder`, MemoLeaf adds exclusions for that video to the local `.stignore`. Other sync clients may propagate deletions or download files again. Avoid cleanup when multiple tools manage the same files.

## 4. Optional media processing

To archive supported social posts and videos, set `CODEXBRIDGE_MEDIA_ENABLED=1` and recreate the container. Transcription and summaries also require a configured worker and model. See the [OBbridge media instructions](https://github.com/TYH-ART/wxbridge#video-links-and-transcription) for dependencies and supported commands.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No memo on the host | WeChat sign-in, sender allowlist, volume mapping, and write permissions |
| The memo appears on the host only | Remote vault selection, memo folder, active notebook, and tag filters |
| The cover keeps waiting | Host availability, request folder, attachment folder, excluded `.bin` files, size limits, and free space |
| An on-demand attachment fails to open | Archive disk availability and device access to `WXBRIDGE_DOWNLOAD_BASE_URL`. Check `WXBRIDGE_DOWNLOAD_HOST_IP` and use a trusted private network. On a phone, localhost points to the phone itself. |
