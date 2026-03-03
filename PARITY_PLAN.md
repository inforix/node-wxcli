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
- `npm run test:node`
- `npm run verify:node`
- 参数/错误流校验：
  - `draft list --count 0`
  - `material upload --type video --file ...`
  - `draft add --format bad`
- `node bin/node-wxcli.js core ...`（强制 Go 模式）

## 本次收敛：`draft add` markdown/css 渲染

### Before
- Node 曾引入 helper 模式：`draft add --format markdown` 通过 `go run ./src/cmd/markdown_render` 走 Go 渲染助手。
- helper 模式依赖本地 Go 运行时与 helper 源码存在，环境耦合高。
- helper 相关 parity 测试也绑定 Go 测试链路。

### After
- `draft add --format markdown` 改为 **纯 JS 渲染管线**（不再调用 Go helper，不依赖 `go run`）：
  - Markdown 预处理（去 front matter/作者行/H1）
  - JS Markdown 渲染（增强为 GFM-like 常见结构：blockquote/table/task-list/strikethrough/autolink 等）
  - JS CSS 解析 + 选择器匹配 + inline style 级联（含后代/子代/兄弟组合器、结构伪类、属性操作符）
  - 标题 H1 剔除 + 列表收敛 + 换行清理 + style entity 反转义
- `--css-path` 在 Node 侧直接执行 CSS 内联（不再输出 `<style>...</style>` 前缀）。
- helper 模式产物已移除：
  - `src/cmd/markdown_render/main.go`
  - `src/cmd/markdown_render/main_test.go`
  - `src/internal/cmd/node_draft_markdown_parity_test.go`
- 新增 Node-only 渲染测试：`test/draft-markdown-render.test.js`
  - 使用 `node:test` + `vm` 直接加载 `bin/node-wxcli.js` 渲染函数
  - 验证 `draft add --format markdown --css-path` 关键渲染行为（CSS 内联、标题剔除、代码换行 `<br/>`、表格/引用/任务列表等）
- 新增自动化 parity 矩阵：`test/parity-matrix.test.js`
  - 本地 mock Weixin API，逐项比对 Node native 与 `node-wxcli core` 的 JSON 输出一致性
  - 覆盖 `draft/material` 主分支命令与 `429/5xx` 重试路径
- 新增可选真实联调 smoke：`test/live-weixin-smoke.test.js`
  - 通过环境变量 `LIVE_WXCLI_APPID` / `LIVE_WXCLI_APPSECRET`（可选 `LIVE_WXCLI_BASE_URL`）触发真实 API 校验
  - 无凭据时自动 `skip`，不影响本地默认测试链路

### 收敛结论
- 计划内未实现项（CSS 选择器覆盖、Markdown 能力提升、自动化 parity 矩阵、真实联调入口）均已落地到代码与测试入口。
