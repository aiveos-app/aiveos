# AiveMemory 接入指南

AiveMemory 是可选的独立记忆服务。由社区版 Hub（或单机服务）持有管理凭据并提供「记忆中心」，各台 Runner 复用既有身份提交筛选后的事件。

## 1. 快速启用

1. 启动 AiveMemory，在「设置 → 记忆中心」填入管理令牌并连接（默认地址 `http://127.0.0.1:24810`）。跨容器/跨主机部署时展开「自定义服务地址」填写根地址（如 `http://aivememory:24810` 或 `http://192.168.1.50:24810`，**不含 `/v1` 或 `/mcp`**），AiveMemory 需监听 Hub 可达地址（如 `0.0.0.0:24810`）。
2. 在「记忆中心 → 设置」打开**记忆总开关**（默认关闭，作用于当前 Hub 全部执行机）。开启后，会话工作目录自动登记并支持逐目录启停；同机同目录的 Agent 默认共享项目记忆。
3. AiveMemory `1.3.2+` 会自动把普通会话中的提示、工具活动和回复写入「会话记录」，明确表达约定或偏好即可学习；旧会话可通过「从历史会话提取记忆」按页补录。

> 也可通过环境变量 `AIVEOS_MEMORY_URL`、`AIVEOS_MEMORY_TOKEN` 在 Hub 配置中覆盖连接并重启生效。

## 2. 自动采集与经验学习

- **本地筛选与离线队列**：Runner 对用户提示与回复做隐私过滤后入队，工具活动只留工具名与结果状态（详细参数与输出留在原会话）。队列落盘于 `<stateDir>/memory/outbox.json`，单台 Runner 上限 512 条，目录关闭、过期、超容或校验失败自动丢弃。
- **置信度与自动生效**：相同事件重投不重复计次；独立证据提升置信度，反证降低置信度。项目经验达 **70%** 自动生效，达 **80%** 且经至少两个项目独立验证的通用经验可跨项目复用。配置提炼模型后还会自动从正常回合提炼经验；无模型部署仍可使用采集、搜索与明确偏好。
- 可在「记忆中心 → 项目经验」核查来源、置信度，或手动审核、纠正与停用。

## 3. 召回与技能分发

### 新会话首轮自动召回（需 AiveMemory `1.2.0+`）

新建含文本任务的会话时，Runner 用本地筛查后的短任务文本经 Hub 查询项目索引，返回最多 **3 条**已生效经验摘要随任务传入模型（超时上限 **650 ms**，目录关闭、无匹配或离线时直接发起原任务）。

| Agent | 首轮上下文注入方式 | 技能安装目录 |
|---|---|---|
| **Codex** | 原生不可信上下文项（`0.174.0+`） | `.agents/skills` |
| **Claude Code** | SDK 会话提示附加项 | `.claude/skills` |
| **OpenCode** | 原生会话指令（回合结束/退出自动清理） | `.opencode/skills` |
| **Antigravity** | ACP `embeddedContext` 内嵌资源 | `.agents/skills` |

### 按需 MCP 召回与技能管理

- **MCP 接入**：在 AiveMemory 为 Agent 创建受限凭据并在 Hub 配置 `AIVEOS_MEMORY_MCP_TOKENS`。
  - Streamable HTTP：`<Hub 地址>/memory/mcp`
  - Stdio 代理：使用 `aivemem mcp`，设置 `AIVEMEM_URL=<Hub 地址>/memory/agent` 与 `AIVEMEM_TOKEN`
- **技能安装**：在「记忆中心 → 技能」按已发布版本安装、升级、回滚或卸载声明式技能包，遇到本地修改会提示冲突。列表与搜索每页 20 条（搜索翻页需 `1.2.1+`）。

## 4. 运维、托管与验证

- **Hub 托管 Runtime Pack**：设 `AIVEOS_MEMORY_BIN`（二进制绝对路径）、可选 `AIVEOS_MEMORY_CONFIG`（TOML）与 `AIVEOS_MEMORY_DATA_DIR`（默认 `<stateDir>/memory-runtime`），Hub 通过 `AIVEMEM_ADMIN_TOKEN` 托管启停。
- **升级与回滚**：更换二进制前用旧版运行 `aivemem backup --yes`，停 Hub 后用新版跑 `aivemem doctor` 校验通过再切换。
- **优雅降级**：关闭记忆总开关或停止 AiveMemory 内核时，AiveOS 会话、审批与文件功能完全不受影响。
- **集成冒烟**：配置一次性实例的 `AIVEOS_MEMORY_URL` 与 `AIVEOS_MEMORY_TOKEN` 后执行：
  ```sh
  node --import tsx apps/server/scripts/smoke-memory.ts
  ```
  验证 MCP 转发可传 `AIVEOS_MEMORY_SMOKE_AGENT`，需保留 Web 入口可加 `AIVEOS_MEMORY_SMOKE_BROWSER=1`，验证网页首配可追加 `--web-setup`。
