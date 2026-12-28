# 安全策略

> **English summary**: AiveOS is a **single-user** self-hosted tool: one PIN grants full host access for the service account. Never expose it directly to the public internet (always place HTTPS + an authenticated reverse proxy or VPN in front), and never set `AIVEOS_NO_AUTH=true` on a reachable interface. Report vulnerabilities privately via GitHub Security Advisories — not in public issues.

## 支持版本与漏洞报告

当前开源版本为 `0.1.x`（前后端独立版本，见 [docs/releasing.md](docs/releasing.md)），安全修复随最新版本发布，不向旧版回补。

**请勿在公开 Issue 披露未修复漏洞。** 请通过 GitHub **Private vulnerability reporting / Security Advisories** 私下报告，并附受影响的前后端版本（设置页或 `/api/health`）、复现步骤、影响面与修复建议。我们尽量在 **7 天内确认** 并协调披露。

## 威胁模型

AiveOS 是**单用户**工具，不提供多用户、角色、ACL 或用户间隔离。

- **设计边界（非漏洞）**：已登录用户可执行终端命令与文件读写、「完全访问」等同无人值守、代理自身幻觉/误操作、显式启用 `AIVEOS_NO_AUTH=true`、以及攻击者已取得宿主机文件/进程权限。
- **重点防护面**：
  - 认证绕过、PIN 暴力破解、JWT 伪造/过期/撤销
  - 路径逃逸（越过授权范围的文件读写、Diff 与全局配置编辑）
  - WebSocket 同源校验、审批/终端跨会话串线、应用预览沙箱隔离
  - 图片 Token 路径注入与 SVG 等可执行媒体 XSS
  - PIN、JWT 密钥、代理供应商 API Key、Web Push VAPID 私钥与 Runner Token 泄漏至日志、产物或 Git 历史
  - 依赖供应链（锁定版本、lockfile、发布签名与 SHA-256 校验）

## 安全部署清单

- **禁止裸奔公网**：跨网访问务必前置 HTTPS 反向代理或受信任 VPN。
- **保护状态目录**（默认 `.aiveos/`）：内含 `state.json`（PIN 与 JWT 密钥）、`agent-profiles.json`（供应商 API Key）、`web-push-vapid.json`（推送私钥）及会话数据库，应仅限运行账户可读。
- **谨慎开启 `AIVEOS_TRUST_PROXY`**：仅在确有可信反代覆盖 `X-Forwarded-For` 时启用，否则客户端可伪造 IP 绕过登录限流。
- **最小权限原则**：用普通账户运行服务；不需要终端时设 `AIVEOS_TERMINAL=off`；切勿在可访问接口设 `AIVEOS_NO_AUTH=true`。
- **设备丢失应急**：在网页「登出所有设备」或删除 `<stateDir>/state.json` 并重启服务，立即轮换 PIN、JWT 密钥并吊销所有现有会话与推送订阅。
- **升级 Codex CLI**：严格按 [docs/releasing.md](docs/releasing.md#codex-cli-升级流程) 单独验证，防止协议字段静默漂移。

## 第三方代理与测试夹具

- **代理组件**：Codex CLI 精确固定在根 `package.json`；Claude Code 通过 `@anthropic-ai/claude-agent-sdk` 调用；OpenCode 通过锁定版本的 `@opencode/cli` 运行；Antigravity（`agy`）由用户在执行机独立安装。
- **测试证书**：`apps/server/src/distributed/fixtures/` 内的证书与私钥为公开一次性测试夹具，**严禁用于生产部署**。
