# wxcli 功能对齐进度（阶段2）

## 当前状态（Node CLI）

### 已完成 Node 原生实现
- `auth set --appid --appsecret [--name]`
- `auth login [--name]`
- `auth status`
- `auth clear`
- `auth keyring [backend]`
- `config path`

### 已对齐的通用参数（where practical）
- `-j, --json`
- `-p, --plain`
- `--no-input`
- `--base-url`（Node 原生命令兼容解析；其余命令透传 Go）
- `--color`（Node 原生命令兼容解析；其余命令透传 Go）
- `-v, --verbose`（Node 原生命令兼容解析；其余命令透传 Go）

### 存储模型（阶段2新增）
- Node 模式：用户配置目录下 `node-wxcli/config.json` 与 `node-wxcli/secrets.json`
- Go 模式：沿用 `wxcli` 现有配置/密钥存储逻辑
- 两者明确隔离，避免互相覆盖

### 仍由 Go Core 承担
- `draft *`
- `material *`
- 以及未进入 Node 原生范围的其他命令

## 验证入口
- `node bin/node-wxcli.js --help`
- `node bin/node-wxcli.js auth status`
- `node bin/node-wxcli.js config path`
- `node bin/node-wxcli.js core ...`（强制 Go 模式）

## 后续阶段（阶段3+）
1. 扩展 `draft` 命令 Node 原生对齐（参数/输出/错误码）。
2. 扩展 `material` 命令 Node 原生对齐（参数/输出/错误码）。
3. 增加自动化 parity 测试矩阵（Node native vs Go core 对照）。
