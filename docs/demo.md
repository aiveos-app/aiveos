# 从桌面跟进任务，到手机审批，再回到桌面验收

工作站上的 Codex 在修复购物车总价，构建机上的 Claude Code 正在排查一项构建告警。两台机器的会话可在一个工作台里打开。购物车任务等待测试审批时，可以换到手机查看命令并允许一次，回到桌面分屏核对改动及测试结果。

[![播放跨设备演示](media/webp/workflow-poster.webp)](media/workflow.gif)

[播放 GIF](media/workflow.gif) · [本地素材预览](media/index.html)

## 查看实际界面

**桌面工作台**可以并排打开会话和代码改动。左侧是执行机及项目，右侧辅助面板里仍能看到构建机正在运行的任务。

![桌面端分屏查看购物车会话与代码改动，检查器显示构建机任务](media/webp/overview.webp)

**手机审批**会显示同一购物车会话的待确认命令、工作目录和原因。

<img src="media/webp/approval.webp" width="360" alt="手机打开购物车任务，审核测试命令并选择允许执行这一次" />

**桌面文件和终端**可以与会话一起留在工作台。下面的画面预览购物车的空列表状态，终端显示同一执行机上的测试结果。

![桌面分屏预览购物车截图，底部终端显示三个测试通过](media/webp/terminal.webp)

## 重新生成

使用仓库 `.nvmrc` 指定的 Node.js 24。Windows 默认使用已安装的 Edge，其他平台先执行 `npx playwright install chromium`。可用 `AIVEOS_DEMO_BROWSER` 指定浏览器，用 `AIVEOS_FFMPEG` 指定 ffmpeg。

```sh
npm ci
npm run docs:media
npm run docs:media:webp
```

- `npm run docs:demo` 启动仅监听回环地址的交互演示。按终端输出打开桌面或移动会话，使用 `Ctrl+C` 关闭。
- `scripts/docs-media/fixtures.mjs` 提供固定的机器名、工作区、会话、源码、审批、测试输出和预览图片。桌面和手机使用独立浏览器上下文，连接同一个模拟服务。
- 截图使用实际 React 前端。浏览器请求只允许本次演示服务，模拟服务从临时构建提供网页，Agent 事件、文件与终端输出均来自演示数据。
- [素材清单](media/manifest.json)记录视口、分镜时长、数据哈希和产物 SHA-256。浏览器和系统字体版本会影响像素。
