# 代理运行时（Agent Runtime Pack）

- 代理二进制不再和应用发布绑定。升级 Codex / Claude / OpenCode 只换一个目录，不跑 `npm ci`、不重建应用。
- 应用代码本身的升级仍走 [deployment.md](deployment.md) 的流程；这里只解决高频的代理 CLI 更新。

## 布局

```text
<stateDir>/agents/
  codex/
    0.174.0/            # npm 安装出来的独立目录
    current -> 0.174.0  # Windows junction / POSIX symlink
  claude/
    2.1.336/
    current -> 2.1.336
  opencode/
    2.4.4/
    current -> 2.4.4
```

`stateDir` 默认 `.aiveos/`；`AIVEOS_AGENTS_DIR` 可整体覆盖。目录随 `stateDir` 持久化（Docker 下是 `aiveos-data` 卷）。

## 升级

设置页 →「代理运行时」→ 对应行的更新按钮。只下载到执行机器，Hub 只转发请求。

命令行等价：

```bash
npm run agents:update             # 三个都更新
npm run agents:update -- claude   # 只更新一个
```

- 版本来自 [apps/server/src/agents/manifest.ts](../apps/server/src/agents/manifest.ts)：Codex / Claude 是**补丁级范围**（如 `~0.174.0`），OpenCode 是**精确 pin**（`2.4.4`）。客户端只能选择 agent id，不能指定版本。
- 补丁升级不需要重新部署应用；minor / major 升级会改 `manifest.ts`，那一次仍需应用发布（协议措辞可能变化）。
- Codex 更新完成后会重启 app-server：**正在执行的回合会中断**。
- Claude 每回合现起子进程，**下一回合自动生效**，无需重启。
- OpenCode managed 模式更新后会重启私有 server（**当前回合中断**）；attach 模式的外部 service 不受影响，更新只对下一次 spawn 生效。
- 接口：`GET /api/agents` 查状态，`POST /api/agents/:id/update` 启动后台任务（202）；安装期间轮询前者。

## 供应商配置

- 设置页 →「代理」→ 对应代理 →「供应商配置」：分别为 Codex / Claude Code / OpenCode 添加、编辑、删除和启用供应商；保存与启用分开，恢复按钮切回执行机原有配置。
- 「执行机现有配置」直接读取 Agent 原始文件，显示来源路径并提供编辑：Codex `config.toml` / `auth.json` 的 API Key、Claude `settings.json` 的连接与模型别名、OpenCode 配置内的供应商 / 模型。遵循 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`XDG_CONFIG_HOME`、`OPENCODE_CONFIG`。
- 编辑现有配置会写回原文件；修改前备份到 `<stateDir>/agent-config-backups/`，保留注释与无关设置。文件在读取后被其他程序修改时返回 409，须刷新重读。密钥不回传，留空保留；Codex `env_key` 指定的环境凭据须在执行机修改。
- 每份配置包含名称、接口地址、API Key、默认模型；OpenCode 启用时必须有接口地址和模型。Codex 使用 Responses 兼容接口，OpenCode 使用 Chat Completions 兼容接口。
- 配置存于当前 runner 的 `<stateDir>/agent-profiles.json`；Hub 仅转发，切换 runner 后管理另一台机器。
- API Key 以明文保存在执行机状态文件中，仅通过子进程配置注入，不放在 Codex 命令行参数中；接口只返回是否已保存密钥。编辑时密钥留空保留，勾选清除才删除。状态目录应仅允许运行账户访问。
- 新增供应商仅保存到 runner 状态目录；启用时覆盖子进程连接设置，恢复现有配置即移除覆盖。OAuth、MCP、会话文件均不改写。
- 启用或编辑当前配置：Codex / OpenCode 重启并中断正在进行的回合；Claude 下一回合生效。重启失败会恢复原选择并尝试恢复服务。
- Codex / OpenCode attach 到外部服务时可保存配置，不能启用；连接设置由外部服务维护。OpenCode 的 `OPENCODE_CONFIG_CONTENT` 与配置合并时须为 JSON 对象。
- 默认模型用于新建会话；已有会话继续使用其选择的模型，可在会话中手动切换。
- 接口：`GET /api/agent-profiles`、`POST /api/agent-profiles/:agent`、`PATCH /api/agent-profiles/:agent/:id`、`DELETE /api/agent-profiles/:agent/:id`、`POST /api/agent-profiles/:agent/:id/activate`；PATCH 的 `id=native` 编辑原文件（须传 `revision`），activate 的 `id=native` 恢复现有配置。

## Codex 全局设置

设置页通过「代理 → Codex → 全局设置」管理当前执行机运行用户的 Codex 配置。

- 固定规则：浏览、创建和编辑 `CODEX_HOME/AGENTS.md`、`AGENTS.override.md`。未设置 `CODEX_HOME` 时使用 `~/.codex`。读取不存在的规则不会创建空文件；override 存在时优先于普通规则。
- Skills：浏览 `~/.agents/skills` 和 `CODEX_HOME/skills`，并补充当前 Codex 报告的已加载插件技能。可以新建用户技能，编辑 `SKILL.md` 及其目录内的文本脚本、参考文档；保存技能说明时校验 YAML 的 `name`、`description`。插件更新可能覆盖插件技能的修改。
- 记忆：浏览、编辑 `CODEX_HOME/memories` 和 `memories_v2` 下的 Markdown 文件，显示全局配置中的记忆开关。不会修改记忆数据库或自动启用记忆；Codex 的后续整理可能再次更新文件。
- 保存要求文件版本与打开时一致，冲突返回 409，前端保留草稿。原有换行符和文件权限保留，使用同目录临时文件替换。超过 512 KB 或非 UTF-8 的文件仅可浏览；目录链接不能绕过全局文档的访问范围。
- 该功能复用现有执行服务和 Hub 隧道，不启动额外的 Codex 进程，不增加监听端口。编辑文档不会重启 Codex；已有会话可能仍保留先前加载的上下文。

MCP 服务可添加 STDIO 或 HTTP 配置、编辑或移除用户级条目、检查连接和工具，并获取 OAuth 授权链接。插件支持查看已安装和可安装的条目、添加插件来源、安装、启停与卸载。Hooks 支持全局开关、编辑用户级 `hooks.json` 和内联定义，以及按 Codex 报告的版本信任和启停用户 Hook。连接外部 Codex App Server 时，内联 Hooks 设置通过该服务写入，`hooks.json` 由外部服务所在机器管理。

## Claude Code 全局设置

「代理 → Claude → 全局设置」读写当前执行机上运行 Claude Code 的用户配置。执行机设置了 `CLAUDE_CONFIG_DIR` 时，AiveOS 使用该目录。

- 固定规则可编辑用户 `CLAUDE.md` 和 `rules/` 下的 Markdown。Skills 可新建用户技能，并浏览和编辑用户技能与已启用用户插件的技能文件。
- 记忆页浏览和编辑各项目 `projects/<project>/memory/` 下的 Markdown，以及用户设置中指定的自动记忆目录。
- MCP 服务可添加、编辑或移除用户级定义，也可检查所选项目的连接。启停状态按项目保存，与 Claude Code 的 `/mcp` 开关一致。OAuth 授权通过执行机终端中的 `claude mcp login <name> --no-browser` 完成。
- 插件管理通过当前执行机的 Claude CLI 添加插件来源，浏览目录，安装、启停和卸载用户级插件。
- Hooks 页读写用户 `settings.json` 中的 `hooks` 和 `disableAllHooks`。修改单个 Hook 时可在定义编辑器中更新或删除它。

## 在执行机启用 Antigravity

Antigravity CLI（`agy`）由 Google 独立发布。安装 AiveOS Runner 后，请在运行 Runner 的系统账户下安装 CLI，运行 `agy --version` 确认安装，再运行 `agy acp --login` 完成登录。也可以在工作台选中该执行机，通过「设置 → 代理 → Antigravity」配置 Gemini API Key。 [Google Antigravity 安装说明](https://antigravity.google/docs/getting-started/?tab=cli)

Runner 优先使用 `ANTIGRAVITY_BIN`。未指定时，会先检查进程的 `PATH`，再检查默认安装路径。Windows 默认为 `%LOCALAPPDATA%\agy\bin\agy.exe`，macOS 和 Linux 默认为 `~/.local/bin/agy`。自定义安装路径可在 Runner 的 `aiveos.env` 中用 `ANTIGRAVITY_BIN` 指定完整路径，再重启 Runner 读取配置。

## OpenCode 和 Antigravity 全局设置

- OpenCode 在执行机的 XDG 配置目录管理 `AGENTS.md`、Skills 和本地 Hook 插件。MCP 和插件可按文件编辑 `opencode.json`、`opencode.jsonc` 或 `OPENCODE_CONFIG` 指定的文件。MCP 用 `mcp.servers`，插件用 `plugins`。OpenCode 服务负责加载这些配置与插件。
- Antigravity 个人规则和 Skills 读取 `~/.gemini` 下的原生目录。全局 `/learn` 保存的规则和技能在相应页面编辑。
- Antigravity 的 MCP 和 Hooks 分别写入 `~/.gemini/config/mcp_config.json` 和 `hooks.json`。按命名定义启停 Hooks。插件使用执行机的 `agy plugin` 查询、安装、启停和卸载。

## 解析优先级

| 场景 | 使用 |
|---|---|
| 设置了 `CODEX_BIN` | 该路径（最高优先级） |
| `agents/codex/current` 有可用二进制 | 运行时包 |
| 否则 | 应用 `node_modules` 里的内置版本 |
| 最后 | PATH（Docker 的 `/opt/codex-cli`） |

Claude 只在运行时包可用时传 SDK 的 `pathToClaudeCodeExecutable`；否则用 SDK 自带的 CLI。

OpenCode 的优先级是 `OPENCODE_BIN` → `agents/opencode/current` → 内置 → PATH。
运行时包里的 `@opencode/cli` postinstall 已按 CPU 在普通 / baseline 之间选好二进制，
优先用它；Windows 的 PATH 回退会把 npm 的 `.cmd` shim 交给 `cmd.exe /d /s /c`。

`current` 在**每次 spawn 时重新解析**：Codex 重启 app-server、Claude 每个回合、OpenCode 下一次 attach/spawn 都会读到新值。

## 回滚与兼容

- 旧版本目录保留，回滚 = 把 `current` 指回旧目录（或删除 `current` 用内置版本）。
- 新 Codex 包起不来时，安装任务会自动把 `current` 切回上一版。
- `manifest.ts` 是白名单：只列经过本应用验证的版本。Codex 的 app-server 协议没有版本协商，**不要加「latest」或自动追新**。
- OpenCode 的 HTTP API 标注 experimental，所以用精确 pin；升版必须重跑 `npm run smoke:opencode` 并核对事件字段。
- 升代理版本时：同步 `manifest.ts`、内置依赖及锁文件；OpenCode 同步版本闸门和 `allowScripts` → 跑 Codex / Claude / OpenCode 冒烟及审批测试 → 再发布。

## 故障排查

```bash
curl http://localhost:3000/api/agents        # active / source / installed / error
```

- `source: bundled`：包没装或不可用，正在用内置版本。
- `source: missing`：两边都找不到，代理不可用。
- `error`：上一次安装失败的原因；填满错误时先看服务日志里的 `[npm]` 与 `[agents]` 行。
- 安装需要执行机器能访问 npm registry，并存在 `npm`；这一步与应用的 `node_modules` 无关。
