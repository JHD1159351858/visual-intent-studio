// Inspect a disposable copy. Its sandbox cannot access the workbench or its data.
export async function inspectGeneratedPage(html: string, signal: AbortSignal): Promise<string[]> {
  const widths = [1440, 390];
  const results = await Promise.all(widths.map(width => inspectAtWidth(html, width, signal)));
  return results.flat();
}

function inspectAtWidth(html: string, width: number, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.inert = true;
    frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:820px;opacity:0;pointer-events:none;z-index:-2147483647;border:0`;
    const token = crypto.randomUUID();
    const probe = `<script>(function(){
      var problems=[];
      addEventListener('error',function(e){if(e instanceof ErrorEvent) problems.push('页面脚本运行出错：'+String(e.message).slice(0,100))});
      addEventListener('unhandledrejection',function(){problems.push('页面初始化出现未处理的异步错误')});
      addEventListener('load',function(){setTimeout(function(){
        var root=document.documentElement, body=document.body;
        function visible(el){var r=el.getBoundingClientRect(), s=getComputedStyle(el);return r.width>1&&r.height>1&&r.right>0&&r.left<innerWidth&&r.top<innerHeight&&r.bottom>0&&s.visibility!=='hidden'&&s.display!=='none'}
        if(!body||(!body.innerText.trim()&&!Array.from(body.querySelectorAll('svg,canvas,img,video,[data-vis-photo]')).some(visible))) problems.push('页面打开后没有正文或可见图像');
        if(root.scrollWidth>innerWidth+20 && !['hidden','clip'].includes(getComputedStyle(root).overflowX) && !['hidden','clip'].includes(getComputedStyle(body).overflowX)) problems.push('页面宽出视口 '+(root.scrollWidth-innerWidth)+' 像素');
        for(var img of document.images){if(visible(img)&&img.complete&&!img.naturalWidth)problems.push('首屏图片未加载：'+String(img.alt||'未命名图片').slice(0,50))}
        for(var el of document.querySelectorAll('[data-vis-photo]')){if(visible(el)&&getComputedStyle(el).backgroundImage==='none')problems.push('首屏摄影没有显示')}
        parent.postMessage({token:${JSON.stringify(token)}, issues:problems.slice(0,5)},'*');
      },450)});
    })();<\/script>`;
    const finish = () => {
      clearTimeout(timer); window.removeEventListener('message', receive);
      signal.removeEventListener('abort', abort); frame.remove();
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.data?.token !== token || !Array.isArray(event.data.issues)) return;
      const issues: string[] = event.data.issues.filter((issue: unknown) => typeof issue === 'string').slice(0, 5);
      finish(); resolve([...new Set(issues)].map(issue => width + 'px：' + issue.slice(0, 160)));
    };
    const abort = () => { finish(); reject(signal.reason); };
    const timer = setTimeout(() => { finish(); reject(new Error('浏览器未能完成成品页加载检查，可以重试。')); }, 10000);
    signal.addEventListener('abort', abort, { once: true });
    window.addEventListener('message', receive);
    frame.srcdoc = html.replace(/<script(?=[\s>])|<\/head>/i, match => probe + match);
    document.body.append(frame);
  });
}
