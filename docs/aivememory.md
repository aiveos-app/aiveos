
# AiveMemory 接入

AiveMemory 是可选的独立记忆进程。社区版的 Hub 或单机服务提供记忆中心，Runner 通过现有身份提交本机筛选出的事件。Hub 持有运行时的管理凭据。

## 启用

1. 启动 AiveMemory，再到「设置 → 记忆中心」填写管理令牌并连接。默认地址为 `http://127.0.0.1:24810`。独立部署在其他主机或容器时，展开「自定义服务地址」填写 Hub 能访问的 HTTP 或 HTTPS 服务根地址，省略 `/v1` 和 `/mcp` 等路径。同一 Docker 网络可以填 `http://aivememory:24810`，其中 `aivememory` 是服务名。局域网可以填 `http://192.168.1.50:24810`，其中 IP 为 AiveMemory 主机的地址。AiveMemory 需监听 Hub 能访问的网卡地址，例如 `0.0.0.0:24810`。
2. 使用 AiveMemory 1.2 或更新版本时，在「记忆中心 → 设置」开启记忆总开关。总开关默认关闭，适用于当前 Hub 的全部执行机。开启后，Agent 工作目录随会话自动登记，目录可独立暂停或恢复。同一执行机同一目录下使用的 Agent 默认共享项目记忆。
3. 使用 AiveMemory 1.3.2 或更新版本时，普通会话中的提示、工具结果和回合回复会自动出现在「会话记录」。明确表达项目规则或个人偏好即可开始学习。已有会话可以通过「从历史会话提取记忆」指定会话和页数。

要替换已有连接，在 Hub 服务配置中设置 `AIVEOS_MEMORY_URL` 和 `AIVEOS_MEMORY_TOKEN`，然后重启 Hub。安装脚本和现有部署可继续使用原运行时数据目录。升级时已有目录与项目的关联会自动载入。同一目录此前为不同 Agent 设置了不同项目时，各 Agent 继续使用原项目。目录开关同时作用于该目录下的 Agent。

## 自动采集

Runner 使用各 Agent 的会话事件记录用户提示、完成的工具活动和回合回复。提示和工具活动在回合进行时就可以入队。提示和回复保存经过隐私过滤的有限文本。工具活动保留工具信息和结果状态，详细参数和原始输出留在原会话。

队列位于执行机状态目录中的 `memory/outbox.json`。Runner 确认目录开启后才写入队列。短暂断线时，最近确认已启用的目录可以继续入队。Hub 在投递时重新验证权限。单台 Runner 最多排队 512 条。目录关闭、信号到期、超出队列容量或内容校验失败时，相应信号会被丢弃。

「会话记录」在入库后即可搜索。AiveMemory 的 `[learning].enabled` 默认开启。在普通对话中说「这个仓库以后用 pnpm」或「以后用中文回复」，系统会学习项目约定或个人偏好。对于从实践中学习的经验，独立证据会提高置信度，反证会使置信度下降。相同事件重投只算一次。项目经验达到 70% 置信度可自动生效，达到 80% 且经至少两个项目独立验证的通用经验可供同一用户跨项目复用。召回时核对适用条件。可在「项目经验」检查置信度和来源、纠正或停用。

配置提炼模型后，AiveMemory 也会从正常结束的回合提炼项目经验。模型需要引用实际的用户指示或测试证据，结论在独立会话得到支持后才会自动生效。采集、基本搜索、明确偏好和已验证测试经验都可以在没有模型的部署中使用。

AiveOS 借鉴 AgentMemory 的事件采集和离线重试，以及 ECC 根据独立证据调整置信度的做法。采集使用已接入 Agent 的会话事件，在执行机上过滤后入队。 [AgentMemory 采集](https://github.com/rohitg00/agentmemory#memory-pipeline) · [ECC 置信度](https://github.com/affaan-m/ECC/blob/main/skills/continuous-learning-v2/SKILL.md#confidence-scoring)

## 召回与技能

### 新会话自动召回

按目录自动登记和启停需要 AiveMemory `1.2.0` 或更新版本。目录开启时，命中的经验会随任务上下文发送给当前 Agent 所用的模型。

从 AiveOS 创建含文本任务的新会话时，Runner 在首轮使用通过本地筛查的短任务文本发起查询。Hub 验证 Runner 身份并查询该目录对应的项目，AiveMemory 使用本地索引返回最多三条相关且已生效的经验摘要。Agent 收到的是带 ID 和版本的参考资料。目录关闭、无匹配、服务离线或超过 650 毫秒时，仍发起原任务。续接既有会话和后续回合可通过 MCP 按需召回。

Codex App Server `0.174.0` 起使用原生不可信上下文项。Claude Code 使用 SDK 的会话提示附加项。由 AiveOS 管理的 OpenCode 通过原生会话指令接收参考资料，已验证 `2.4.4`。Antigravity 使用 ACP 的内嵌资源，取决于运行时声明的 `embeddedContext` 能力，已验证 `1.5.27`。各 Agent 的原生会话记录可能保留已传入的上下文。

OpenCode 会在回合结束、发送失败或正常关闭时清理 AiveOS 写入的会话条目。强制终止进程可能使该条目留在原会话。

### 按需召回与技能

有原生 MCP 支持的 Agent 可在各自的设置中添加 AiveMemory。由运行时创建按项目和能力限制的独立凭据，然后在 Hub 的 `AIVEOS_MEMORY_MCP_TOKENS` 中列出允许远程转发的凭据。Streamable HTTP 地址为 Hub 地址加 `/memory/mcp`。只向 Agent 提供其自己的凭据。具备 stdio 配置入口的 Agent 可使用独立发行版的 `aivemem mcp` 代理，并在其环境将 `AIVEMEM_URL` 指向 Hub 地址加 `/memory/agent`，通过 `AIVEMEM_TOKEN` 传入受限凭据。配置由用户通过原生入口保存。各 Agent 的 MCP 配置、发现时间和续接行为以其安装版本为准。

在记忆中心查看候选、来源、关系和版本。用户可以审核、提供独立验证、归档或永久删除。技能的测试报告、审核和发布对应同一内容摘要。在「技能」选择已发布版本和已确认的项目目录，即可查询安装状态、安装或卸载。卸载与升级校验本地文件，遇到用户修改会提示冲突。切换发布版本后可以再次安装来应用回滚。此安装入口接受声明式文档包。

项目记忆、搜索结果、技能和后台任务每页显示 20 条。搜索结果翻页需要 AiveMemory `1.2.1` 或更新版本。

Codex 和 Antigravity 使用项目的 `.agents/skills`，Claude Code 使用 `.claude/skills`，OpenCode 使用 `.opencode/skills`。Agent 的技能发现和信任行为由各自运行时管理。

## 运维

由 Hub 管理 Runtime Pack 时，设置 `AIVEOS_MEMORY_BIN` 为已验证发行二进制的绝对路径。`AIVEOS_MEMORY_CONFIG` 可指向 TOML 的绝对路径，`AIVEOS_MEMORY_DATA_DIR` 可指向专用数据目录。默认目录为 Hub 状态目录下的 `memory-runtime`。此模式使用标准 `AIVEMEM_ADMIN_TOKEN` 变量向子进程传入凭据，并从 Hub 的回环 HTTP 地址获取监听端口。启动与重启在后台完成。运行日志和诊断可用独立运行模式检查。

更换 Runtime Pack 前，用旧版本执行 `aivemem backup --yes` 并保留校验清单。停止 Hub 后，用新版本运行 `aivemem doctor` 检查现有数据，确认后切换二进制路径并启动 Hub。备份恢复到独立目录，校验通过后再切换目录。

关闭记忆总开关后，AiveOS 暂停自动登记、采集、首轮召回和历史导入。目录设置及已有记忆可继续查阅。再次开启时按保存的目录设置恢复。停止内核时，AiveOS 仍处理会话、审批和工作区操作。重新启动时使用同一数据目录。内核数据库和模型配置由 Hub 主机管理，记忆中心显示服务返回的运行状态。

使用一次性 AiveMemory 实例和默认规则提炼功能，设置对应的 `AIVEOS_MEMORY_URL`、`AIVEOS_MEMORY_TOKEN` 后运行以下命令。

```sh
node --import tsx apps/server/scripts/smoke-memory.ts
```

验证 Hub 的 MCP 转发时，为一次性运行时配置一个仅能读取 `smoke-shared-project` 的 `auth.profiles`，将对应凭据通过 `AIVEOS_MEMORY_SMOKE_AGENT` 传入 smoke。脚本会验证跨 Runner 和 Provider 的项目内召回及未授权请求。再设置 `AIVEOS_MEMORY_SMOKE_BROWSER=1` 时，脚本会在测试后保留构建好的 Web 入口，便于检查记忆中心。

Smoke 会验证总开关和目录开关、回合内采集、删除、自动生效、跨项目召回及适用条件。对于已启动的一次性内核，可追加 `--web-setup` 同时验证网页连接。
