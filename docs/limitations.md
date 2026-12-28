# 已知限制

本文记录当前实现明确承认的边界，方便使用与开发前规避踩坑。工程规范见 [AI.md](../AI.md)。

## 权限与安全

- **单用户设计**：无多用户、角色、ACL 或配额。登录后即拥有执行账户的终端与文件权限，「完全访问」档允许无人值守执行，暴露公网前请务必阅读 [SECURITY.md](../SECURITY.md)。
- **新建会话的沙箱预设会被输入框覆盖**：每回合实际生效的是输入框上的权限卡（Claude 4 档、Codex 3 档、OpenCode 2 档）。新建时选了只读，发消息前仍需确认输入框停在只读档。
- **部分细粒度 `(sandbox, approvalPolicy)` 组合在输入框无法表达**：认不出的组合会回落显示为「按需确认」，绝不会误点亮「完全访问」，实际下发以屏幕当前选中档位为准。
- **Claude 自动判断不向手机抛审批**：分类器无法判定时会直接拦截动作；Antigravity 自动判断依赖账号与终端沙箱，高风险操作仍可能请求确认。

## 代理与会话

- **Claude 不检测并发写入者**：仅防本服务重复 attach，不会像 Codex 那样触发「会话被占用」只读态。
- **Codex `request_user_input` 未全链路实测**：代码已完成字段映射，但依赖它之前需连真实 `app-server` 验证。
- **未发过消息的 Codex 空会话在服务重启后消失**：`app-server` 仅在跑过回合后落盘 rollout，重启后读该会话会返回 404。
- **Codex 协议错误按文案识别**：如 `thread not loaded` / `no rollout found` / `is not materialized yet`，升级 Codex 版本时须逐条回归验证。
- **后台终端列表与强杀目前仅 Codex 支持**：Auxiliary 辅助面板中的「后台终端」对其他 Agent 暂只展示会话内运行中的命令与任务记录。

## OpenCode

- **无 OS 沙箱**：仅提供「按需确认 / 完全访问」两档（`plan` 仍可执行 shell，故不提供只读）。
- **HTTP API 为 experimental**：按 `manifest.ts` 精确锁定版本（attach 兼容 `2.3.x` / `2.4.x` / `2.6.x`），不兼容版本会报不可用。
- **断线无事件回放**：重连时靠 active 列表、待审批与最新消息重建，极短增量可能缺失，刷新以 transcript 为准。
- **表单与功能边界**：表单暂不支持 `external`（如 OAuth）；与桌面 TUI 共用会话无写锁（建议优先 attach 同一后台 service）；暂不支持 fork、历史图片回读、斜杠命令与原生 diff/revert。
- **Windows 服务账户差异**：不同账户运行可能导致 `service.json` 与 DB 路径错位，建议显式设置 `OPENCODE_ATTACH_URL` 或 `OPENCODE_SERVICE_FILE`。

## 转写、媒体与缓存

- **图片缓存无容量上限且不随会话删除**：`.aiveos/images/` 是纯只读缓存，随时可整目录清空，下次读转写自动重建；图片丢失时缩略图自动隐藏不显裂图。
- **Claude 大会话首次打开较慢**：`getTranscript` 需反向窗口读取 JSONL，首次打开可达百毫秒级；旧版 `c:<轮数>` 游标在并发新回合时可能漂移（前端按 item id 去重兜底）。
- **会话列表搜索范围**：Codex 仅搜标题，Claude 在已拉取的会话摘要上做子串匹配，不搜全文正文。
- **Claude 自动压缩余量**：按上一回合 `modelUsage.contextWindow` 预留 20% 余量；单回合工具输出极端膨胀时仍可能触顶，可手动发 `/compact`。
- **会话元数据上限 500 条**：`MAX_ENTRIES = 500` 淘汰最老记录时，可能静默清除极老会话的归档或置顶状态。

## 前端与移动端

- **仅支持简体中文**：目前无 i18n 机制。
- **Artifact 审阅批注暂存浏览器内存**：刷新页面会清空未提交的批注草稿；Auxiliary 辅助面板目前仅在桌面右侧栏展示。
- **真机覆盖不足**：语音输入（依赖 Web Speech API，主要在 Android Chrome 可用）、移动端 Diff 与真机 iOS Safari / Android Chrome 尚未做全量真机回归。
- **浏览器测试环境**：工作台烟雾脚本（`npm run test:workbench-browser --workspace=@aiveos/web`）依赖本机 Edge/Chromium，目前需手动执行。

## 部署与多执行机

- **前后端生效方式不同**：前端 `dist` 实时读盘、刷新生效；后端 `dist` 启动载入，改接口契约后必须重启服务。
- **Windows NSSM 重启耗时**：停止超时 15 秒，请先 `Stop-Service -Force` 轮询至 `Stopped` 再 `Start-Service`。
- **多 Runner 远期未实现项**：Hub 持久化离线历史索引、一次性短配对码、执行幂等账本与事件序号补发，详见 [multi-runner.md](multi-runner.md#后续规划)。
