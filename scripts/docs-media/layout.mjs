const escapeHtml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

const base = `
  * { box-sizing: border-box }
  body {
    margin: 0;
    color: #edf2f4;
    background: #11181c;
    font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  h1, p, figure { margin: 0 }
  img { display: block; max-width: 100%; height: auto }
  a { color: #a8ead6 }
`

export function workflowLayout(image, { title, note, isMobile }) {
  const copy = `<div class="copy"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(note)}</p></div>`
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<style>
${base}
  body {
    width: 1200px;
    height: 760px;
    padding: 14px 26px 20px;
    background: radial-gradient(ellipse at 74% 12%, #24433f, transparent 67%), #11181c;
  }
  h1 { font-size: 26px; line-height: 1.25; letter-spacing: -.02em }
  p { color: #becec9; font-size: 15px; line-height: 1.55; margin-top: 4px }
  .desktop .copy {
    display: flex; align-items: baseline; justify-content: space-between; gap: 20px; min-height: 55px;
  }
  .capture { overflow: hidden; border: 1px solid #60817a; border-radius: 12px; background: #15191b }
  .desktop img { width: 100% }
  .mobile {
    height: 100%; display: grid; grid-template-columns: 430px 340px; gap: 72px;
    align-items: center; justify-content: center;
  }
  .mobile h1 { max-width: 350px; font-size: 53px; line-height: 1.2; letter-spacing: -.04em }
  .mobile p { max-width: 335px; margin-top: 20px; font-size: 21px }
  .mobile .capture { border-radius: 24px; padding: 5px }
  .mobile img { width: 100%; border-radius: 18px }
</style>
<main class="${isMobile ? 'mobile' : 'desktop'}">
  ${copy}
  <figure class="capture"><img src="${escapeHtml(image)}" alt=""></figure>
</main>
</html>
`
}

export function galleryLayout() {
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AiveOS · 跨设备演示</title>
<style>
${base}
  main { max-width: 1248px; margin: auto; padding: 36px 24px 56px }
  h1 { font-size: clamp(26px, 4vw, 38px) }
  h2 { margin: 40px 0 12px; font-size: 22px }
  p { margin: 12px 0 16px; color: #bbc9ce; line-height: 1.65 }
  figure { margin-top: 18px }
  img { border: 1px solid #3d5157; border-radius: 12px }
  button {
    padding: 8px 14px; border: 0; border-radius: 8px; background: #a8ead6; color: #152820;
    font: inherit; font-weight: 650; cursor: pointer;
  }
</style>
<main>
  <h1>AiveOS 跨设备演示</h1>
  <p>桌面同时跟进工作站和构建机，用手机确认购物车任务的测试，再回到桌面审查改动。</p>
  <button type="button" id="toggle" aria-controls="motion">播放演示</button>
  <figure><img id="motion" src="webp/workflow-poster.webp" alt="桌面分屏跟进任务、手机审批与桌面验收"></figure>
  <h2>桌面工作台</h2>
  <img src="webp/overview.webp" alt="分屏显示购物车会话与代码改动，右侧检查器显示构建机任务">
  <h2>手机审批</h2>
  <img src="webp/approval.webp" width="360" alt="手机上核对购物车测试的命令和原因">
  <h2>桌面媒体和终端</h2>
  <img src="webp/terminal.webp" alt="预览空购物车截图，终端显示三项测试通过">
  <p><a href="../demo.md">复现演示</a> · <a href="manifest.json">素材清单</a></p>
</main>
<script>
  const button = document.getElementById('toggle')
  const image = document.getElementById('motion')
  let playing = false
  button.addEventListener('click', () => {
    playing = !playing
    image.src = playing ? 'workflow.gif' : 'webp/workflow-poster.webp'
    button.textContent = playing ? '停止动画' : '播放演示'
  })
</script>
</html>
`
}
