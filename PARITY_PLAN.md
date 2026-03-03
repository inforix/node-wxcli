# wxcli 功能对齐进度（阶段2）

## 当前状态（Node CLI）

### 已完成 Node 原生实现
- `auth set --appid --appsecret [--name]`
- `auth login [--name]`
- `auth status`
- `auth clear`
- `auth keyring [backend]`
- `config path`
- `draft add/get/list/delete`
- `material get/list/delete/count/upload/add-news/update-news`

### 已对齐的通用参数（where practical）
- `-j, --json`
- `-p, --plain`
- `--no-input`
- `--base-url`（Node 原生命令实际生效；其余命令透传 Go）
- `--color`（Node 原生命令兼容解析）
- `-v, --verbose`（Node 原生命令兼容解析）

### 存储模型（阶段2新增）
- Node 模式：用户配置目录下 `node-wxcli/config.json` 与 `node-wxcli/secrets.json`
- Go 模式：沿用 `wxcli` 现有配置/密钥存储逻辑
- 两者明确隔离，避免互相覆盖

### 仍由 Go Core 承担
- 明确走 `node-wxcli core ...` 的调用
- 以及未来新增、尚未进入 Node 原生范围的其他命令

## 验证入口
- `node bin/node-wxcli.js --help`
- `node bin/node-wxcli.js draft --help`
- `node bin/node-wxcli.js material --help`
- `node bin/node-wxcli.js auth status`
- `node bin/node-wxcli.js config path`
- 参数/错误流校验：
  - `draft list --count 0`
  - `material upload --type video --file ...`
  - `draft add --format bad`
- `node bin/node-wxcli.js core ...`（强制 Go 模式）

## 剩余差距（阶段2收尾）
1. `draft add` 在 `--format markdown` / `--css-path` 场景下，当前 Node 渲染链路为简化实现，尚未与 Go 版 `mdinline + markup` 完全字节级一致。
2. 尚未补齐自动化 parity 测试矩阵（Node native vs Go core 对照，含 mock API/重试路径）。
3. 真实微信 API 联调验证（含二进制 material 回包）需在可联网环境补跑。
