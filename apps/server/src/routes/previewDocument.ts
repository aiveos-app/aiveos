import { init, parse } from 'es-module-lexer'

// This code executes in an opaque origin. It has no access to the workbench DOM,
// session cookie or storage. Only the random per-port mount is passed to the app.
function bootstrap(prefix: string) {
  const literal = JSON.stringify(prefix)
  return `<script>(()=>{
  const mount=${literal}, origin=location.origin;
  const map=value=>{
    const url=new URL(value,location.href);
    if(url.origin!==origin||url.pathname===mount||url.pathname.startsWith(mount+'/'))return url.href;
    url.pathname=mount+url.pathname;
    return url.href
  };
  const notify=(kind,reason)=>{if(parent!==window)parent.postMessage({type:'aiveos-preview',kind,reason,width:innerWidth,height:innerHeight,path:location.pathname.slice(mount.length)+location.search+location.hash},origin)};
  const fetchPage=window.fetch.bind(window);
  window.fetch=(input,options)=>fetchPage(input instanceof Request?new Request(map(input.url),input):map(input),options);
  const open=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(method,url,...rest){return open.call(this,method,map(url),...rest)};
  const Socket=WebSocket;
  window.WebSocket=class extends Socket{
    constructor(url,protocols){
      if(protocols==='vite-hmr'){
        const target=new URL(url);
        const path=target.pathname.startsWith(mount+'/')?target.pathname.slice(mount.length):target.pathname;
        url=origin.replace(/^http/,'ws')+mount.replace('/api/preview-app/','/ws/preview-app/')+path+target.search
      }
      super(url,protocols)
    }
  };
  for(const name of ['pushState','replaceState']){
    const fn=history[name].bind(history);
    history[name]=(state,title,url)=>{fn(state,title,url==null?url:map(url));notify('navigate')}
  }
  addEventListener('resize',()=>notify('resize'));
  // Report direction only, including scrolling inside nested application panes.
  const positions=new WeakMap();
  let scheduled=false;
  addEventListener('scroll',event=>{
    const el=event.target===document?document.scrollingElement:event.target;
    if(!el||scheduled)return;
    scheduled=true;
    requestAnimationFrame(()=>{
      scheduled=false;
      const y=el.scrollTop, last=positions.get(el)||0;
      if(y<=0||Math.abs(y-last)>=16){
        positions.set(el,y);
        notify('scroll',y>last?'down':'up')
      }
    })
  },{passive:true,capture:true});
  addEventListener('popstate',()=>notify('navigate'));
  addEventListener('hashchange',()=>notify('navigate'));
  addEventListener('error',event=>{
    if(event.target instanceof HTMLScriptElement||event.target instanceof HTMLLinkElement)notify('warning','部分脚本或样式加载失败');
    else if(event instanceof ErrorEvent)notify('warning','应用运行时出错，请检查开发服务日志')
  },true);
  addEventListener('unhandledrejection',()=>notify('warning','应用请求或模块加载失败'));
  addEventListener('DOMContentLoaded',()=>notify('ready'));
  })()</script>`
}

export async function rewriteModule(source: string, prefix: string) {
  await init
  try {
    const [imports] = parse(source)
    let output = '',
      cursor = 0
    for (const entry of imports) {
      if (!entry.n?.startsWith('/') || entry.n.startsWith('//')) continue
      const start = entry.d >= 0 ? entry.s + 1 : entry.s
      output += source.slice(cursor, start) + prefix
      cursor = start
    }
    return output + source.slice(cursor)
  } catch {
    return source
  }
}

export function rewriteCss(css: string, prefix: string) {
  return css.replace(/(url\(\s*["']?|@import\s+["'])\/(?!\/)/gi, `$1${prefix}/`)
}

export async function previewHtml(source: string, prefix: string) {
  let html = source.replace(/(\s(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/gi, `$1${prefix}/`)
  // Nested pages retain their own directory for relative URLs.
  const parts = html.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/gi)
  for (let i = 1; i < parts.length; i += 2) {
    const tag = parts[i]
    const start = tag.indexOf('>') + 1,
      end = tag.toLowerCase().lastIndexOf('</script')
    if (/\btype\s*=\s*["']module["']/i.test(tag.slice(0, start)))
      parts[i] = tag.slice(0, start) + (await rewriteModule(tag.slice(start, end), prefix)) + tag.slice(end)
  }
  html = parts.join('')
  const script = bootstrap(prefix)
  if (/<head(?:\s[^>]*)?>/i.test(html)) return html.replace(/<head(?:\s[^>]*)?>/i, (m) => m + script)
  return html.replace(/^(?:\s*<!doctype[^>]*>)?/i, (m) => m + script)
}
