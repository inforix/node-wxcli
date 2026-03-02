# Node CLI 迁移说明（wxcli -> node-wxcli）

## 1. 快速审查结论

- 当前仓库是 **Go CLI** 项目，主入口为 `src/cmd/wxcli/main.go`，命令实现集中在 `src/internal/cmd/`。
- 现有核心命令能力包含：`auth`、`config`、`draft`、`material`（由 Kong 命令框架解析）。
- 仓库当前没有 `package.json`，尚未具备 Node CLI 包结构，无法直接 `npm install -g` 或 `npx` 使用。
- 仓库存在 `bin/wxcli`（本地编译产物，Linux ELF），不适合作为跨平台 npm 包内置可执行文件。

## 2. 迁移目标

将项目改造成可分发的 Node CLI 包，满足：

1. 支持 `npm install -g` 后直接执行。
2. 支持 `npx` 直接运行。
3. 在不重写 Go 业务逻辑前提下，保留核心命令能力（至少可调用现有 Go Core）。
4. 增加本地验证流程，验证 `--help`、打包与 `npx` 执行。

## 3. 迁移策略

采用“**Node 包装层 + Go Core 透传**”方案：

- 新增 Node 可执行入口：`bin/node-wxcli.js`。
- Node CLI 提供：
  - `--help`（包装层帮助）
  - `core` 子命令（显式调用 Go Core）
  - 默认透传模式（未命中包装层命令时，参数直接转发到 Go Core）
- Core 执行策略：
  - 优先执行本地 `./bin/wxcli`（若存在且可执行）
  - 否则执行 `go run ./src/cmd/wxcli ...`

## 4. 计划修改项

1. 新增 `package.json`
   - 配置 `bin`、`files`、`engines`、`scripts`
   - 指定包名与版本
2. 新增 `bin/node-wxcli.js`
   - 实现帮助输出
   - 实现 Go Core 调用与错误提示
3. 更新 `README.md`
   - 增加 Node CLI 的安装与运行方式
4. 执行本地验证
   - `node bin/node-wxcli.js --help`
   - `npm pack`
   - `npx ./<tgz> --help`（或等效）

## 5. 验收标准

- `node bin/node-wxcli.js --help` 返回 0 并展示帮助。
- `npm pack` 成功生成 `.tgz`。
- `npx` 运行打包产物并执行 `--help` 成功。
- 可通过 `node-wxcli core --help`（或默认透传）进入现有 Go 命令体系。

## 6. 已知限制（迁移后仍存在）

- 当前方案在没有本地 `./bin/wxcli` 时依赖本机安装 Go（调用 `go run`）。
- npm 包内不包含跨平台预编译二进制；首次执行 Go Core 可能触发编译耗时。
- 该阶段以“可调用/可分发”为优先，未引入完整 Node 原生命令重写。
