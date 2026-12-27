# AiveOS 安装与升级管理器

GitHub Actions 将应用编译后打包。安装入口 `hub-install.sh`、`runner-install.sh` 及对应 PowerShell 脚本下载独立管理器，由管理器完成首次安装和命令行升级。

- Hub 与远程 Runner 共用应用包，由安装参数配置角色。
- 安装时自动准备本地 Node.js、PM2 和锁定的应用依赖。
- 运行依赖按指纹缓存，应用升级复用符合条件的依赖环境。
- 管理器安装在持久目录，负责下载、校验、准备版本、切换服务、健康检查与回滚。
- 支持多镜像源（默认 GitHub + Gitee，可通过 `AIVEOS_UPDATE_MIRRORS` 或签名 `manifest.json` 的 `mirrors` 扩展 OSS / R2 等静态 HTTPS 镜像）：检查更新使用错峰对冲竞速，下载包使用记忆优选、交叉重试与低速熔断；Node.js 运行时与 `npm ci` 支持 `npmmirror.com` 自动回退。
- 网页「设置 → 应用升级」使用同一管理器和持久化更新任务。
- 默认 Hub 浏览器端口为 `24770`，Hub 本机 Runner / Codex / OpenCode 私有端口为 `24771` / `24772` / `24773`，远程 Runner 对应为 `24780` / `24781` / `24782`。
- 首次安装自动避让被占用的未指定端口，选择范围为 `24770–24999`。显式指定的端口必须可用且互不重复。升级保留端口配置。
- 本机健康检查直接连接服务，管理器合并已有的 `NO_PROXY` / `no_proxy` 与回环地址，外部连接继续使用代理配置。

用户安装命令、版本渠道、自定义参数及服务管理见 [一键安装与升级](../docs/quick-install.md)。维护者发布步骤见 [版本与发布](../docs/releasing.md)。
