# 版本与发布

## 独立版本号规则

后端（`apps/server/package.json`）与前端（`apps/web/package.json`）各自维护独立版本号，根 `package.json` 版本不参与部署判断。

- 改后端 → 抬 `apps/server/package.json` 末位 `+1`
- 改前端 → 抬 `apps/web/package.json` 末位 `+1`
- 改 `packages/protocol` 或两端都改 → 两处均抬
- 仅改文档 / 注释 → **不抬**

> 主分支 CI（`version-gate`）与 Gitee 镜像同步均依赖服务端或前端版本号变更触发。

## 发布前检查

```bash
npm ci
npm audit --audit-level=low
npm run lint
npm run check:arch
npm run typecheck
npm test
npm run test:deploy
npm run build:all
```

涉及前端交互时补跑 `npm run test:workbench-browser --workspace=@aiveos/web`；改动代理适配时按需运行 `npm run smoke` / `npm run test:approval` / `smoke-claude.ts` / `smoke:opencode`。

## GitHub Actions 自动发布

首次在仓库 **Settings → Actions → General** 允许使用 `actions/checkout@v4`、`actions/setup-node@v4`、`actions/upload-artifact@v4`、`actions/download-artifact@v4`。

### 1. 主分支滚动开发版（`latest`）

推送 `main` 且抬升版本号后，[CI 工作流](../.github/workflows/ci.yml) 按序执行：
1. `version-gate`：校验版本号变更。
2. `verify` + `native`：执行 lint、架构检查、类型检查、覆盖率单测、部署测试、前后端构建及 Linux `x64`/`arm64` 原生模块编译。
3. `package-latest` → `publish-latest`：串行打包并更新 `latest` 预发行版（保留上一轮压缩包防并发下载中断；**仓库不可开启禁止修改 `latest` 标签的不可变策略**）。
4. `sync-gitee-latest`（配置 `GITEE_TOKEN` 时）：同步 `main`、`latest` 标签与 Release 资产至 Gitee 镜像。

### 2. 正式版本发布

1. 确认前后端版本号与 [CHANGELOG.md](../CHANGELOG.md) 已更新，推送 `main` 并等待 CI 通过。
2. 推送仓库级版本标签（格式 `v<server版本>-<web版本>`）：
   ```bash
   git tag v0.1.157-0.1.274
   git push origin refs/tags/v0.1.157-0.1.274
   ```
3. [Release 工作流](../.github/workflows/release.yml) 完成构建、打包、SHA-256 校验与发布并设为 Latest（同时可由 Gitee 同步工作流同步镜像）。

### 3. 发布资产与签名

每次发布包含：共享预编译应用包（`aiveos-app-*.tar.gz`）、独立管理器（`aiveos-manager-*.tar.gz`）、各平台原生模块预编译包、4 个平台安装脚本（`hub-install.{sh,ps1}` / `runner-install.{sh,ps1}`）、`manifest.json`、`SHA256SUMS`，以及配置了 `RELEASE_SIGNING_PRIVATE_KEY`（Ed25519 PEM）时生成的 `manifest.sig`。

- 正式安装入口：`releases/latest/download/`
- 主分支开发版入口：`releases/download/latest/`

### 4. 发布后验收

核对 GitHub Release 资产完整、4 个安装脚本可正常返回 200，并在隔离环境验证 Hub 首装、添加远程 Runner 及重复执行安装脚本升级/拒绝升级流程。

## 本地打包

```bash
npm run release -- --release-url=https://github.com/aiveos-app/aiveos/releases/download/v0.1.157-0.1.274
```

产物输出到已 gitignore 的 `release/`（加 `--skip-verify` 跳过重复检查，`--allow-dirty` 允许脏工作区）。

## Codex CLI 升级流程

`@openai/codex` 在根 `package.json` 中精确固定（无 `^`），`app-server` 无协议版本协商，必须单独提 PR 升级：

1. 修改根 `package.json` 的 `@openai/codex` 版本并同步 `apps/server/src/agents/manifest.ts`。
2. 执行 `npm ci` 与 `npm run gen:codex-types`（输出到 `packages/protocol/src/generated/`）。
3. 核对生成的协议字段与文案差异。
4. 实测 `npm run smoke`、`npm run test:approval`、`npx tsx apps/server/scripts/smoke-image.ts`。
5. 同步更新 [limitations.md](limitations.md) 中的受影响条目。

## 回滚

- **前端 / 后端手工部署**：前端替换上一版 `apps/web/dist` 刷新生效；后端替换 `apps/server/dist` 并重启。
- **PM2 管理器 / Windows 更新脚本**：切换健康检查失败时自动恢复上一可用版本，保留配置与数据；回滚后核对 `/api/health` 的 `build` 与 `buildOnDisk` 一致。
