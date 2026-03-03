# node-wxcli

Node.js CLI for Weixin Official Account (公众号) draftbox and permanent material operations.

## Features

- Auth: `set/login/status/clear/keyring`
- Config: `path`
- Draftbox: `add/get/list/delete`
- Material: `get/list/delete/count/upload/add-news/update-news`
- Output modes: default human, `--json`, `--plain`
- Markdown rendering + CSS inlining for `draft add --format markdown`

## Install

```bash
npm install -g node-wxcli
node-wxcli --help
```

Or use with `npx`:

```bash
npx --yes node-wxcli --help
```

Run from local repo without publish:

```bash
npx --yes --package file:. node-wxcli --help
```

## Quick Start

Set credentials:

```bash
node-wxcli auth set --appid YOUR_APPID --appsecret YOUR_APPSECRET
node-wxcli auth status --json
```

Check local config paths:

```bash
node-wxcli config path
```

## Draftbox

Add a draft using HTML:

```bash
node-wxcli draft add \
  --title "Hello" \
  --content "<p>Hi</p>" \
  --thumb-media-id MEDIA_ID
```

Add a draft using Markdown from stdin:

```bash
cat article.md | node-wxcli draft add \
  --title "Hello" \
  --content - \
  --format markdown \
  --css-path ./assets/style.css \
  --thumb-media-id MEDIA_ID
```

List/get/delete drafts:

```bash
node-wxcli draft list --offset 0 --count 10 --no-content 1 --json
node-wxcli draft get MEDIA_ID --json
node-wxcli draft delete MEDIA_ID
```

## Material

Count materials:

```bash
node-wxcli material count --json
```

Upload material:

```bash
node-wxcli material upload --type image --file ./cover.png --json
node-wxcli material upload --type thumb --file ./cover.png --json
```

News material:

```bash
node-wxcli material add-news \
  --title "Hello" \
  --content "<p>Hi</p>" \
  --thumb-media-id MEDIA_ID

node-wxcli material update-news MEDIA_ID \
  --index 0 \
  --title "Updated" \
  --content "<p>Updated</p>" \
  --thumb-media-id MEDIA_ID
```

## Output Modes

- Default: human-readable
- `--json`: machine-readable JSON
- `--plain`: key=value lines

## Node-mode Storage

Defaults:

- macOS: `~/Library/Application Support/node-wxcli/`
- Linux: `~/.config/node-wxcli/`
- Windows: `%APPDATA%/node-wxcli/`

Files:

- `config.json` (appid/name/backend)
- `secrets.json` (appsecret/access_token)

Override base directory:

```bash
export NODE_WXCLI_CONFIG_DIR=/custom/path
```

## Environment Variables

- `NODE_WXCLI_CONFIG_DIR`: override Node-mode config directory
- `WXCLI_KEYRING_BACKEND`: `auto|keychain|file`
- `LIVE_WXCLI_APPID`: appid for live smoke test
- `LIVE_WXCLI_APPSECRET`: appsecret for live smoke test
- `LIVE_WXCLI_BASE_URL`: optional API base URL override for tests

## Tests

```bash
npm run test:node
npm run test:node:live
```
