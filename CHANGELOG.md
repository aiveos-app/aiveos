# Changelog

AiveOS 的后端和前端使用**独立版本号**，分别记录在
`apps/server/package.json` 和 `apps/web/package.json`。本文件记录仓库层面的
变更；更早的逐条改动见 git 历史。

## Unreleased

当前 workspace 版本：`server 0.1.92` / `web 0.1.169`。

### Added

- 资源管理器支持拖放与批量上传文件和文件夹，提供按执行机显示的上传队列、同名处理和断点续传。社区版支持 WebRTC 直连上传，并可经自建 Hub 或单机 HTTP 续传。Hosted 上传通过站点已建立的 WebRTC 连接使用独立的二进制通道。
- 文件管理器支持在当前执行机新建文件和文件夹。桌面端可通过工具栏或右键菜单在文件树中命名，新建文件后自动打开。
- OpenCode 和 Antigravity 支持按执行机编辑全局规则、Skills、MCP 服务、插件和 Hooks。Antigravity 的 `/learn` 内容可在规则和 Skills 中管理。
- Claude Code 全局设置支持用户规则、Skills、项目自动记忆、MCP 服务、插件和 Hooks。MCP 服务的启停状态按所选项目保存。
- Codex 全局设置支持在当前执行机管理 MCP 服务、插件和 Hooks。
- 桌面会话项目右键支持自定义显示名称，按 Runner 和完整目录路径持久化，显示真实目录以区分同名项目。

- 桌面标签支持关闭左侧、右侧和其他标签页，分屏时按当前标签栏批量关闭。
- 资源管理器支持文件夹右键更名、删除和复制路径，默认跟随会话的 Runner 及工作目录，支持锁定或独立选择目录。
- Antigravity 任务管理同一轮的重复任务查询聚合展示，计划更新使用独立卡片并按步骤显示完成进度。

- Runner 支持用 `AIVEOS_WORKDIR` 单独指定初始工作目录，界面保存的有效用户选择优先。

- 已认证的 Runner 自动发现已挂载磁盘，资源管理器、终端和新建会话均可浏览执行机磁盘并选择工作目录。

- 目录选择器与资源管理器默认隐藏隐藏文件和目录，可按需显示，支持 Windows 隐藏属性及目录链接浏览。

- Codex 和 Antigravity 支持按执行机保存 HTTP、HTTPS 和 SOCKS5 网络代理及直连地址，并可单独重启 Agent。

- 设置支持批量更新 Runner，默认勾选空闲且有可用版本的执行机。选中繁忙节点或全部更新时，可在确认重启影响后统一启动，并查看各台进度。
- Codex 和 Claude 支持从已结束的对话轮次创建会话分支。确认后打开新会话，自动命名并更新侧栏与检查器。
- 桌面侧栏可右键修改 Runner 的显示名称，Hub 保存后工作台同步更新。
- 添加执行机或刷新令牌后，可复制或下载预填 Hub 地址和令牌的 Windows、Linux/macOS 安装脚本。安装器支持无人值守首装。
- 桌面会话侧栏支持右键管理会话、分屏打开，以及从项目目录直接新建会话。未创建会话的项目也可从侧栏发起。Runner 在线状态改为标题行的小圆点，悬停可查看状态。
- 设置的「关于」页面添加 GitHub 仓库链接。
- 桌面设置显示当前执行机，可在同一分类中切换 Runner。移除当前执行机时切到默认 Runner 的设置。

- 桌面单窗格和分屏中，当前选中的会话标签都在项目目录行显示所属 Runner。
- 桌面会话侧栏支持按 Runner 折叠全部项目，并记住刷新前的折叠状态。搜索时临时显示匹配的会话。
- 桌面工作台移除标题栏的 Runner 切换下拉框。原有会话侧栏按 Runner 展示项目，可从会话菜单跨 Runner 分屏。命令面板支持跨 Runner 搜索，检查器显示各 Runner 的会话与待审批，文件和终端沿用各自所属的 Runner。
- Hub 与 Runner 支持一键安装、命令行升级和网页在线升级，可在正式发行版与 `latest` 开发版之间切换。
- GitHub Actions 发布共享预编译应用包、独立升级管理器、安装入口及校验清单。运行依赖按指纹在目标机器缓存，升级通过健康检查确认版本切换，失败时恢复上一可用版本。
- 会话详情显示当前执行机启用的 Provider；显示设置增加“精简模式”，一次隐藏除压缩提示以外的执行细节，保留正常对话并支持继续手动调整。
- 设置页的“代理 → Codex”详情中增加全局设置：浏览、编辑当前执行机的固定规则、Skills 和记忆文件，并支持新建用户技能。
- `LICENSE`（MIT）。
- `SECURITY.md`：威胁模型、漏洞报告渠道和安全部署清单。
- `CONTRIBUTING.md`：开发、验证、PR 和版本号约定。
- `CHANGELOG.md`、`docs/releasing.md`：版本与发布流程。
- GitHub Actions CI、issue 模板、PR 模板。
- Biome 格式化 / lint、覆盖率配置、`typecheck` 脚本。
- `docs/architecture.md`、`docs/deployment.md`、`docs/limitations.md`。

### Security

- 升级 `ws` 到 8.23.1 和 `cross-spawn` 到 7.1.2，修复 WebSocket 内存耗尽和 Windows 批处理命令注入漏洞。
- 升级 `@fastify/static` 到 11.0.0，并更新 `glob`、`minimatch`、React Router、Vite 等受影响的依赖。静态资源服务默认忽略以点开头的文件。
- 升级 `fastify` 到 5.12.7、`@fastify/static` 到 10.1.6（修复目录遍历 /
  路径规范化相关的 4 个 advisory）、`@modelcontextprotocol/sdk` 到 1.32.1，
  以及传递依赖 `fast-uri`、`brace-expansion`。
- 升级 `vitest` / `@vitest/coverage-v8` 到 4.1.12，修复 tinypool 与
  `@vitest/mocker` 的 devDependency 漏洞；`npm audit`（含 devDependencies）
  现在为 0。
- `@fastify/static` 10 的静态注册 / SPA fallback / 路径穿越请求已用独立脚本
  验证，未启动 3000 服务。

### Changed

- 对话点击发送后立即显示进度，Antigravity 启动回合超过一秒时显示等待提示。断线或超时后保留草稿并提示核对对话，Runner 记录 Antigravity 回合的会话加载和配置耗时。
- 自动折叠模式将失败的文件修改与相邻过程步骤一起折叠，摘要只展示包含失败步骤在内的各类调用总次数。
- Antigravity 已完成的任务管理调用随命令及其他工具调用一起自动折叠，展开后可查看任务详情。
- 更新 Codex 至 `0.174.0`、Claude Code 至 `2.1.336`、OpenCode 至 `2.4.4`，并更新 Antigravity 的 ACP SDK 至 `2.12.1`。OpenCode 继续兼容已有的 `2.3.x` 服务，首次加载时会短暂等待模型目录就绪。

- 默认供应商配置改称「沿用执行机配置」，Antigravity 设置说明可复用执行机上的 agy Google 登录。

- 代理详情弹窗的标题显示当前 Runner 名称。

- 桌面和移动端的 Token 用量统一显示在「会话运行信息」中。
- 桌面底部焦点栏显示当前 Runner 的连接方式和延迟，与左侧使用相同规则。右侧检查器的活跃和最近 Agent 支持右键重命名会话。
- 桌面左侧执行机标题显示连接延迟，P2P 和中继连接同时显示连接方式。
- 移动端会话列表用圆点标识执行和提醒状态，工作目录只显示最后一级名称。
- 移动端会话把运行信息和查看改动收进更多菜单，增加状态圆点和上下文用量环。折叠摘要精简文案并支持窄屏换行。
- 移动端顶部和桌面端 Runner 标题隐藏连接方式和延迟。执行机菜单显示连接方式和延迟，自建连接仅显示延迟。OpenCode 不可用状态可在设置中查看。
- 桌面会话侧栏通过分组标题、逐级缩进和连接线区分 Runner、项目及会话，并突出当前会话和项目状态。

- 设置页将供应商配置和全局设置统一收进对应代理详情，采用无边框列表，桌面管理界面随窗口展开。
- 重写 README，面向第一次接触项目的开发者：安全警告前置、修正快速开始、
  移除内部环境信息。
- 拆分后端 `ClaudeProvider` 的运行时 / 转写 / 输入流模块，拆分
  `mapClaudeEvents` 的纯映射工具。
- 拆分前端 `Chat` 和 `Sessions` 页面中的展示组件。
- 服务端构建拆分为 `tsconfig.build.json`，测试文件不再进入 `dist/`；
  `scripts/` 纳入类型检查。
- 前端非首页路由改为 `React.lazy`，并把 React / Radix / Markdown / xterm
  拆成独立 vendor chunk；首屏入口从单个约 1 MB bundle 降到约 300 kB，
  终端和 Markdown 只在打开对应页面时加载。
- 清理全部 a11y lint 警告（按钮 `type`、SVG 替代文本、非交互元素事件），
  确有理由的保留项用带说明的 `biome-ignore`。
- 清理文档中的主机名、内网地址、进程号和内部路径。

### Fixed

- 修复 Hub 和 Runner 的发行版加载上传协议时启动失败的问题。升级管理器会核对协议运行文件后再复用依赖缓存。

- 路径复制提示显示于操作位置附近并自动消失，Git 工作区改动入口使用资源管理器当前 Runner 及根目录。

- 资源管理器的浏览目录独立于默认工作目录，支持在执行机配置的多个访问目录之间切换，目录选择器支持直接输入路径。

- 桌面端「本轮文件改动」扩大查看区域，突出文件名称及路径，按文件默认折叠并支持独立展开。

- 修复新 Runner 使用默认 Codex Provider 创建会话及启用托管 Provider 失败的问题。启动时备份并迁移旧版保留 Provider ID 配置，支持 Agent 首次启动失败后重新启用配置。托管配置沿用 `openai` 会话标识，使用进程内认证，兼容 CLI 和 VS Code 的会话共享与续聊。

- Hosted Runner 支持增量交换 ICE 候选，并报告协商超时与连接失败原因。

- 桌面检查器的「活跃 Agent」显示各会话的 Agent 图标。

- 桌面检查器收到未载入会话的活跃状态时，刷新所属执行机的会话列表。会话结束后按最新活动时间进入「最近 Agent」。

- Hub 和 Runner 缓存已验证的发布信息，在线检查失败或超时后仅显示可向前升级的缓存版本。

- 提交应用升级后可以关闭更新窗口，重新打开时可继续查看批量 Runner 的提交状态和更新进度。

- Antigravity 按当前 agy 设置选择原生认证方式，避免旧 Gemini API Key 覆盖 Google 账号登录。

- 批量更新入口移至设置分区标题，打开后立即显示已知 Runner。检查结果逐台返回，超时的 Runner 可单独重试。
- 修复 Windows PowerShell 5.1 加载 PSReadLine 2.0.0 后，安装器自动安装 Node.js 时检测系统架构失败的问题。
- 资源管理器默认显示隐藏文件和目录，包括桌面文件树和移动端文件列表。
- 桌面会话重命名成功后，顶部标签和右侧检查器立即显示新标题。
- 设置明确显示离线或读取失败的状态，支持重新读取系统和更新信息。

- 多 Runner 工作台的终端默认跟随焦点窗格。固定终端和当前窗格的执行目标不一致时，确认目标后才允许输入。

- Windows 更新及 Codex 重启时回收所属子进程，避免残留进程占用端口；PM2 启用 IPC 优雅退出和进程树清理。
- Codex：不同 provider key 的会话可只读查看历史并“创建副本继续”，副本使用当前配置，保留单进程和单端口；修复启动参数对 provider key 的解析。
- README 的「直接跑」快速开始没有构建后端，干净 clone 上 `npm start` 会失败。
- README 中的测试数量已过期；改为描述测试分层，不再硬编码数量。
- 路由中 `sandbox` / `approvalPolicy` 的 `any` 类型改为协议枚举。
- Claude：显式开启自动压缩，并按模型上下文窗口留 20% 余量；首回合从模型目录
  的 `[1m]` 标记推断。修复 DeepSeek 1M 会话在工具密集回合超过
  1,048,576 token 硬上限、返回 400 `maximum context length` 的问题。

## 历史版本

当前发布版本请查看两个 workspace 的 `package.json`。最近的用户可见变更包括：

- 代理失败与重试的可见性、部署安全恢复（server 0.1.21 / web 0.1.35）。
- 转写按条目预算分页（`items`），替代固定轮数。
- Claude 转写跨压缩边界完整读取。
- 会话列表显示创建时间。
