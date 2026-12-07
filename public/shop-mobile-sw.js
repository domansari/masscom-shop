const assets='shop-mobile-shell-v1';
const shell=new URL('/',self.location.origin).href;
const staticPaths=new Set(['/app.js','/styles.css','/tenant-import.js','/dashboard-logo.png','/kirayedaar-import-template.xlsx']);
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(assets);
    const page=await fetch(shell,{cache:'reload'});
    if(!page.ok)throw new Error('Shop shell unavailable');
    const html=await page.clone().text();
    const files=[...html.matchAll(/(?:src|href)="(\/(?:app\.js|styles\.css)(?:\?[^"]*)?)"/g)].map(match=>match[1]);
    if(files.length!==2)throw new Error('Shop assets unavailable');
    await cache.addAll([...files,'/tenant-import.js?v=father1','/dashboard-logo.png']);
    await cache.put(shell,page);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const request=event.request;
  const url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(request.mode==='navigate' && url.pathname==='/'){
    event.respondWith((async()=>{
      const cache=await caches.open(assets);
      try {
        const response=await fetch(request);
        if(response.ok)return response;
      } catch {}
      return await cache.match(shell)||Response.error();
    })());
  } else if(staticPaths.has(url.pathname)){
    event.respondWith((async()=>{
      const cache=await caches.open(assets);
      const cached=await cache.match(request);
      if(cached)return cached;
      const response=await fetch(request);
      if(response.ok)await cache.put(request,response.clone()).catch(()=>{});
      return response;
    })());
  }
});
