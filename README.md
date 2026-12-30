<p align="center">
  <img src="apps/web/public/icon-192.png" width="72" alt="" />
</p>

# AiveOS 灵舵

**在一个工作台里管理多台机器上的 AI 编程任务**

当 Agent 分别在开发机和服务器上工作，打开浏览器就能看到哪个任务在跑、哪个需要你确认。坐在电脑前可以分屏审查代码，离开电脑后可以用手机接着处理同一会话。

开源、可自托管。Codex、Claude Code、OpenCode 和 Antigravity 在你自己的电脑或服务器上运行。

[快速开始](#快速开始) · [查看演示](docs/demo.md) · [English](#english)

![桌面工作台同时显示工作站上的购物车修复、代码改动和构建机上运行的任务](docs/media/webp/overview.webp)

[自定义桌面工作台的壁纸和玻璃效果](docs/desktop-appearance.md)

## 从发起任务到验收

- **在电脑上并排工作。** 按执行机和项目找会话，把正在跑的任务、源码、交付物审阅和 Diff 放进不同窗格。右侧辅助面板集中展示活跃任务、待审批、子代理/Swarm 与后台终端，随时在目标机器打开终端或用跨机 Bots 协调任务。
- **换到手机继续同一会话。** 支持桌面通知与 PWA Web Push 提醒审批和完工，换到手机查看输出、处理审批或审阅计划，也可拍照/传图补充上下文，回到桌面继续验收。
- **在执行机上管理项目文件。** 浏览、新建和编辑文件，预览 Markdown、图片、GIF 和浏览器支持的视频。文件和文件夹可批量上传，上传中断后可以继续。
- **核对 Git 改动。** 桌面打开「源代码管理」，手机进入「文件 → 改动」。分别查看未暂存和将提交的内容，按文件或改动块暂存，核对后再提交。
- **预览开发服务。** 点击会话或终端里的「在执行机预览」，也可以在「应用预览」中输入 `5173/orders`。服务通过执行机连接访问，参见[预览范围与部署要求](docs/multi-runner.md#应用预览)。

[播放桌面 → 手机 → 桌面演示 GIF](docs/media/workflow.gif) · [查看手机审批和桌面媒体预览](docs/demo.md)

## 快速开始

### 在一台机器上安装

在要管理的项目目录中打开终端，安装 Hub。它提供浏览器入口，并启动同机的 Runner。

**Linux / macOS**

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.sh | sh
```

**Windows PowerShell**

```powershell
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.ps1').RawContentStream.ToArray())))
```

1. 打开安装器打印的地址并用 PIN 登录。Hub 默认使用 `24770`，实际端口以安装器输出为准。
2. 在执行机上登录或配置你要用的 Agent。回到工作台，选择项目和 Agent，发起第一条任务。
3. 手机和电脑位于同一受信任网络时，可用手机浏览器打开 Hub 的局域网地址。

> 社区版为单用户自托管。登录后可使用执行账户的权限操作文件和终端。跨网访问时请配置受信任的 VPN 或 HTTPS 反向代理，并按安全指南限制访问。 [安全部署](SECURITY.md#安全部署清单) · [Hub TLS](docs/hub-tls.md)

### 添加另一台执行机

打开「设置 → 执行机器 → 添加执行机」，选择目标平台，把生成的命令粘贴到目标机器的项目目录中运行。Runner 会主动连接 Hub。看到它在线后，就可以在同一工作台打开它的项目和会话。

[安装与升级](docs/quick-install.md) · [多 Runner 工作台](docs/multi-runner.md) · [Docker 和源码部署](docs/deployment.md)

## 文档

| 我想要 | 阅读 |
| --- | --- |
| 配置 Agent 或模型 | [代理运行时和供应商设置](docs/agent-runtime.md) |
| 了解权限与使用限制 | [已知限制](docs/limitations.md) · [安全策略](SECURITY.md) |
| 参与开发或发布 | [贡献指南](CONTRIBUTING.md) · [架构](docs/architecture.md) · [版本与发布](docs/releasing.md) |
| 看近期变化 | [变更记录](CHANGELOG.md) |

## English

**One workspace for coding tasks across your machines.** Follow Codex, Claude Code, OpenCode, and Antigravity sessions in your desktop browser. Spot approvals, review diffs side by side, and open a terminal on the machine running the task. Pick up the same session on your phone.

AiveOS Community Edition is open source and self-hosted. Start with a Hub and its local Runner, then connect other machines when you need them.

[Install AiveOS](docs/quick-install.md) · [Watch the demo](docs/demo.md) · [MIT License](LICENSE)
