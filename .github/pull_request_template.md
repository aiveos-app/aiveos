## 改动内容

<!-- 一句话说明这个 PR 做了什么，以及为什么需要它。 -->

## 验证

- [ ] `npm run lint`
- [ ] `npm run check:arch`
- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run test:deploy`
- [ ] `npm run build:all`
- [ ] 涉及前端交互时，已跑 `npm run test:workbench-browser --workspace=@aiveos/web`（或说明原因）
- [ ] 涉及真实代理行为时，已跑对应的 `test:*` / `smoke:*` 脚本（或说明原因）

## 版本号

- [ ] 后端有代码改动 → 已抬高 `apps/server/package.json`
- [ ] 前端有代码改动 → 已抬高 `apps/web/package.json`
- [ ] 仅改文档 / 注释，未抬版本
- [ ] 未顺手升级 Codex CLI 固定版本（如需升级，请单独说明并附验证结果）

## 安全与文档

- [ ] 无 `.aiveos/`、`certs/`、`release/`、`runner-credentials.json` 或任何真实凭据/内网信息
- [ ] 涉及权限、终端、文件写入或认证时，已说明安全边界影响
- [ ] 已同步更新受影响的 README / docs（契约、命令、部署方式、已知限制）
