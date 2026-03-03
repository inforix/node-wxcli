# wxcli

Weixin CLI for subscription accounts. Manages auth, access_token caching, and draftbox/material operations.

## Features

- Draftbox: add/get/list/delete
- Material: get/list/delete/count/upload/update-news for permanent materials
- Auth: Node mode stores AppID in `config.json` and AppSecret/access_token in `secrets.json` (no keyring dependency); Go core keeps existing platform behavior
- Output modes: human (default), JSON, plain
- Retry/backoff for 429/5xx
- Go core keyring backend selection on macOS/Windows

## Install

### npm / npx (Node CLI)

`node-wxcli` stage-2 parity table:

| Command group | Parity status | Notes |
| --- | --- | --- |
| `auth` | Node-native (`set/login/status/clear/keyring`) | Uses Node-mode `config.json` + `secrets.json` |
| `config` | Node-native (`path`) | Uses Node-mode storage |
| `draft` | Node-native (`add/get/list/delete`) | Uses Node token refresh + Weixin API calls; markdown/css rendering is pure JS (no Go helper) |
| `material` | Node-native (`get/list/delete/count/upload/add-news/update-news`) | Includes JSON/plain/human output parity |
| Other / future commands | Go core fallback (`node-wxcli core ...`) | Uses `./bin/wxcli` or `go run ./src/cmd/wxcli` |

Commands outside the table’s Node-native set are forwarded to the Go core CLI. If no local `./bin/wxcli` exists, Go 1.24+ is required at runtime (`go run ./src/cmd/wxcli ...` fallback).

```bash
# Global install
npm install -g node-wxcli
node-wxcli --help

# Execute with npx
npx --yes node-wxcli --help
```

Examples:

```bash
node-wxcli auth status --json
node-wxcli config path
node-wxcli draft list --json
node-wxcli material count --plain
node-wxcli core auth status --json
node-wxcli core --help
```

Node mode stores local data under the user config directory (`node-wxcli/config.json` and `node-wxcli/secrets.json`), which is intentionally separate from Go CLI storage (`wxcli/...`). Set `NODE_WXCLI_CONFIG_DIR` to override the Node-mode directory.

### macOS (Homebrew Cask)

```bash
brew tap inforix/wxcli
brew install --cask wxcli
```

### Linux (deb/rpm)

Download the `.deb` or `.rpm` from GitHub Releases, then install:

```bash
# Debian/Ubuntu
sudo dpkg -i wxcli_<version>_linux_amd64.deb

# RHEL/CentOS/Fedora
sudo rpm -i wxcli_<version>_linux_amd64.rpm
```

### Build from source

```bash
go build -o bin/wxcli ./src/cmd/wxcli
```

## Configuration

AppID is stored in config.json. On macOS/Windows, AppSecret/access_token are stored in the keyring; on Linux they are stored in config.json.

For Node mode (`node-wxcli` native commands), config and secrets are stored in a separate `node-wxcli` directory (`config.json` + `secrets.json`), and Node mode does not depend on OS keyring.

```bash
wxcli config path
node-wxcli config path
```

## Auth

Set AppID/AppSecret:

```bash
wxcli auth set --appid YOUR_APPID --appsecret YOUR_SECRET
node-wxcli auth set --appid YOUR_APPID --appsecret YOUR_SECRET
```

Interactive login:

```bash
wxcli auth login
node-wxcli auth login
```

Check status:

```bash
wxcli auth status
wxcli auth status --json
wxcli auth status --plain
node-wxcli auth status --json
```

Clear secrets:

```bash
wxcli auth clear
node-wxcli auth clear
```

Keyring backend (macOS/Windows):

```bash
wxcli auth keyring
wxcli auth keyring auto
wxcli auth keyring keychain
wxcli auth keyring file
node-wxcli auth keyring
node-wxcli auth keyring file
```

## Draftbox

Add a draft:

```bash
wxcli draft add --title "Hello" --content "<p>Hi</p>" --thumb-media-id MEDIA_ID
```

Optional: comments are enabled by default. Disable with `--need-open-comment 0` (alias `--need_open_comment`). Require fans-only comments with `--only-fans-can-comment 1` (alias `--only_fans_can_comment`).
Optional: set article author with `--author "Your Name"`.

For `node-wxcli draft add --format markdown [--css-path ...]`, markdown rendering and CSS inlining run in pure JavaScript. This path no longer executes `go run` helper binaries and supports broader GFM-like structures (table/blockquote/task-list/strikethrough/autolink) plus richer selector matching for CSS inline.

Read HTML content from stdin:

```bash
npx markdown-to-html-cli --source article.md --style=./style.css | \
  wxcli draft add --title "Hello" --content - --thumb-media-id MEDIA_ID
```

Get a draft:

```bash
wxcli draft get MEDIA_ID
```

List drafts:

```bash
wxcli draft list --offset 0 --count 10 --no-content 1
```

Delete a draft:

```bash
wxcli draft delete MEDIA_ID
```

## Material

Get a permanent material (news/video JSON or binary media):

```bash
wxcli material get MEDIA_ID
```

Save binary material to a file:

```bash
wxcli material get MEDIA_ID --output ./downloads
```

Upload a permanent material (image/voice/video/thumb):

```bash
wxcli material upload --type image --file ./path/to/image.jpg
wxcli material upload --type video --file ./path/to/video.mp4 --title "Video" --description "Intro"
```

Upload a permanent news material:

```bash
wxcli material add-news --title "Hello" --content "<p>Hi</p>" --thumb-media-id MEDIA_ID
```

Update a permanent news material:

```bash
wxcli material update-news MEDIA_ID --index 0 --title "Hello" --content "<p>Hi</p>" --thumb-media-id MEDIA_ID
```

List permanent materials (news titles per article are shown):

```bash
wxcli material list --type image --offset 0 --count 10
```

Delete a permanent material:

```bash
wxcli material delete MEDIA_ID
```

Get material counts:

```bash
wxcli material count
```

## Output Modes

- Default: human‑readable
- `--json`: JSON output to stdout
- `--plain`: key=value lines (script‑friendly)

Examples:

```bash
wxcli draft list --json
wxcli auth status --plain
```

## Base URL Override (testing)

```bash
wxcli --base-url http://127.0.0.1:9000 draft list --json
```

## Tests

```bash
# Node-only validations (rendering + selector coverage + node/core parity matrix + retry paths)
npm run test:node
npm run verify:node

# Optional real Weixin API smoke (skips unless LIVE_WXCLI_APPID/LIVE_WXCLI_APPSECRET are set)
npm run test:node:live

# Go suite (for Go core)
CGO_ENABLED=0 go test ./...
```

## Security Notes

- On macOS/Windows, AppSecret/access_token are stored in the keyring, not config.json
- On Linux, AppSecret/access_token are stored in config.json (0600)
- Keyring backend can be configured via `wxcli auth keyring` or env vars on macOS/Windows
- Node mode (`node-wxcli` native auth/config) stores secrets in `node-wxcli/secrets.json` (0600), separate from Go mode
- Error output redacts `secret=` and `access_token=` query params

## Environment Variables

- `WXCLI_KEYRING_BACKEND`: `auto|keychain|file`
- `WXCLI_KEYRING_PASSWORD`: password for file backend (non‑interactive)
- `NODE_WXCLI_CONFIG_DIR`: override Node mode config directory (`node-wxcli`)
- `LIVE_WXCLI_APPID`: optional appid for `npm run test:node:live`
- `LIVE_WXCLI_APPSECRET`: optional appsecret for `npm run test:node:live`
- `LIVE_WXCLI_BASE_URL`: optional base URL override for `npm run test:node:live`
