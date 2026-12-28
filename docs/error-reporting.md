# 代理错误展示与 Windows 安全重启说明

## 1. 代理重试与失败展示契约

- **重试归一化**：Claude 实时 `system/api_retry`（snake_case）、历史 JSONL `system/api_error`（camelCase）与 Codex `error.willRetry` 统一归一化为实时重试横幅 + 可折叠的「自动重试记录」。重试不代表回合结束，收到正常输出后移除横幅但保留记录；无流式 delta 的合成错误直接生成错误卡片。
- **显式手动重试**：失败后在输入框上方展示「重试上一条」，仅用户点击后才按当前权限/模型/推理档位重发；原图片读取失败时中止并提示重选。若上一条仅有失败诊断而无实际回复/工具输出，且内容未改动，重试复用原气泡并保留错误记录（实时与刷新一致）。
- **失败态持久化**：`turn.completed.error` 必须渲染为错误卡片，后续 `session.status=idle` 不得抹除失败原因；Claude 历史按 `isApiErrorMessage`、Codex 按 `turn.error` 恢复，刷新后仍保留「本轮失败」。SDK 子进程未返回 result 即退出时必须按失败收尾，不得永久停在运行中。
- **验证方式**：`npm test`、`npm run build:all`，以及隔离假服务脚本 `node apps/web/scripts/smoke-errors.mjs <web-dist> <截图目录>`。

## 2. Windows NSSM 安全重启（维护参考）

NSSM 托管的服务不可依赖服务内会话自行重启：须先在外部构建候选产物，再通过 SYSTEM 计划任务运行 `scripts/windows/safe-restart.ps1`（不改变原服务登录账户、环境变量与凭据）。

- **任务目录结构**：含候选 `server/`、`web/`、脚本副本、`job.json`（`root/service/node/nssm`）及 `baseline.json` / `expected.json`（仅健康检查参数，不落盘密钥）。
- **执行流程**：先加 `-VerifyOnly` 校验基线，再正式更新；脚本有界停服、备份旧 `dist`、替换并校验 HTTPS / 版本 / Codex ready / Runner 在线 / 会话与前端资源，任一步失败自动回滚旧 `dist` 并复验，结果写入 `result.json`。
- 实际发布验收记录请附在对应 PR / Release 中，勿在仓库文档记录机器特定信息。
