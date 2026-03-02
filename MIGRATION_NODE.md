# Node CLI 迁移说明（wxcli -> node-wxcli）

## 当前阶段

迁移已进入“阶段2（局部 Node 原生 + Go Core 透传）”：

- 已支持 npm/npx 运行：`node-wxcli`
- 已保留 Go Core 透传：`node-wxcli core ...` 及未原生命令
- 已新增 Node 原生命令子集：
  - `auth set/login/status/clear/keyring`
  - `config path`

## 阶段2实现要点

1. 命令执行模型
   - Node 原生命令优先匹配（auth/config 子集）
   - 其余命令保持透传到 Go Core（`./bin/wxcli` 或 `go run ./src/cmd/wxcli`）
2. 参数兼容
   - 原生命令支持 `--json` / `--plain` / `--no-input`
   - 对 `--base-url` / `--color` / `--verbose` 做“where practical”兼容解析
3. 存储隔离
   - Node 模式：用户配置目录 `node-wxcli/config.json` + `node-wxcli/secrets.json`
   - Go 模式：沿用 `wxcli` 原有配置/密钥机制
   - 两种模式数据互不覆盖

## 验证清单（阶段2）

- `node bin/node-wxcli.js --help`
- `node bin/node-wxcli.js auth status`
- `node bin/node-wxcli.js config path`
- `node bin/node-wxcli.js core --help`

## 后续计划（阶段3+）

1. 将 `draft` 命令迁移为 Node 原生实现。
2. 将 `material` 命令迁移为 Node 原生实现。
3. 增加 Node/Go 行为对照测试，覆盖输出与错误码兼容性。
