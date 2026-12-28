# 代理运行时与供应商设置

代理二进制与应用发布解耦：补丁级升级 Codex / Claude / OpenCode 无需重建应用，只切换 `<stateDir>/agents/<id>/current` 指向即可。应用本身升级见 [app-update.md](app-update.md)。

## 1. 运行时包布局与升级

```text
<stateDir>/agents/   # 默认 .aiveos/agents/，可用 AIVEOS_AGENTS_DIR 覆盖
  codex/<version>/   (current -> 0.179.0)
  claude/<version>/  (current -> 2.1.353)
  opencode/<version>/(current -> 2.6.6)
```

在「设置 → 代理运行时」点击更新，或在执行机运行：

```bash
npm run agents:update             # 全部更新
npm run agents:update -- claude   # 更新单个代理
```

- **版本白名单**：来源为 [manifest.ts](../apps/server/src/agents/manifest.ts)（Codex / Claude 为补丁范围 `~x.y.z`，OpenCode 因实验性 HTTP API 精确 pin）。客户端不能指定任意版本。
- **重启影响**：Codex 更新后重启 `app-server`、OpenCode managed 模式重启私有服务（均会中断当前回合）；Claude 每回合独立进程，下一回合自动生效；OpenCode attach 外部服务不受影响。
- **回滚**：旧版本目录保留，把 `current` 指回旧目录或删除即回退内置版本；Codex 新版启动失败会自动回退。

### 二进制解析优先级（每次 spawn 重新解析）

| 代理 | 解析顺序（高 → 低） |
|---|---|
| **Codex** | `CODEX_BIN` → `agents/codex/current` → 应用内置版本 → `PATH`（Docker 为 `/opt/codex-cli`） |
| **Claude Code** | `agents/claude/current` → SDK 内置 CLI |
| **OpenCode** | `OPENCODE_BIN` → `agents/opencode/current` → 应用内置版本 → `PATH` |
| **Antigravity (`agy`)** | `ANTIGRAVITY_BIN` → `PATH` → 默认路径（Windows `%LOCALAPPDATA%\agy\bin\agy.exe`；macOS/Linux `~/.local/bin/agy`） |

### 启用 Antigravity（`agy`）

在运行 Runner 的系统账户下独立安装 `agy`（[Google Antigravity 文档](https://antigravity.google/docs/getting-started/?tab=cli)），确认 `agy --version` 可用后，任选一种方式登录：
- 终端执行 `agy acp --login`；或在工作台「设置 → 代理 → Antigravity」中发起 Google 账号授权登录（支持使用已保存的 Antigravity 网络代理）；或配置 Gemini API Key。

## 2. 自定义供应商与网络代理

在「设置 → 代理 → 对应代理 → 供应商配置」管理当前执行机的连接配置（存于 `<stateDir>/agent-profiles.json`，Hub 仅转发）：

- **执行机现有配置**：直接读写原生配置文件（Codex `config.toml` / `auth.json`、Claude `settings.json`、OpenCode 配置），写入前自动备份至 `<stateDir>/agent-config-backups/`；外部并发改动返回 `409`。
- **自定义供应商**：配置名称、接口地址、API Key（仅注入子进程、接口不回传明文，留空保留原值）与默认模型；保存与启用分离，可随时一键恢复执行机原有配置。
- **生效与限制**：启用或编辑当前配置会重启 Codex / OpenCode（中断运行中回合），Claude 下一回合生效；attach 到外部服务的 Codex / OpenCode 仅支持保存、不可覆盖启用。
- **网络代理**：Codex 与 Antigravity 支持按执行机配置 HTTP / HTTPS / SOCKS5 代理与直连名单，并可单独重启对应 Agent。

## 3. 各代理全局设置（规则 / Skills / MCP / 插件 / Hooks）

所有全局文档编辑均带乐观锁防覆盖（冲突返回 `409` 并保留草稿）、保留原换行符与权限、不额外拉起常驻进程：

| 代理 | 规则与记忆 | Skills | MCP / 插件 / Hooks |
|---|---|---|---|
| **Codex**（`CODEX_HOME` / `~/.codex`） | `AGENTS.md` / `AGENTS.override.md`；`memories/` 与 `memories_v2/` | `~/.agents/skills`、`CODEX_HOME/skills` 与插件技能 | 用户级 STDIO/HTTP MCP（含 OAuth）、插件管理、`hooks.json` 与内联 Hooks |
| **Claude Code**（`CLAUDE_CONFIG_DIR` / `~/.claude`） | 用户 `CLAUDE.md`、`rules/`；项目 `memory/` 与自动记忆 | 用户技能与已启用插件技能 | 用户级 MCP（按项目启停；OAuth 用 `claude mcp login <name> --no-browser`）、CLI 插件、用户 `settings.json` Hooks |
| **OpenCode**（XDG / `OPENCODE_CONFIG`） | `AGENTS.md` | XDG Skills 目录 | 编辑 `opencode.json(c)` 中的 `mcp.servers`、`plugins` 及本地 Hook 插件 |
| **Antigravity**（`~/.gemini`） | 个人规则与 `/learn` 规则 | 个人 Skills 与 `/learn` 技能 | `~/.gemini/config/mcp_config.json`、`hooks.json` 及 `agy plugin` 管理 |

## 4. 故障排查

```bash
curl http://localhost:3000/api/agents   # 查看 active / source / installed / error
```

- `source: bundled`：未安装运行时包，正在使用内置版本。
- `source: missing`：运行时包与内置/PATH 均不可用。
- `error` 非空时查看服务端日志里的 `[npm]` / `[agents]` 行，确认执行机可访问 npm registry 且系统存在 `npm`。
