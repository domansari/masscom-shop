// Retire the old worker at its existing registration URL.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>key.startsWith('shop-mobile-shell-') || key==='shop-mobile-private-v1')
    .map(key=>caches.delete(key)));
  await self.clients.claim();
  await self.registration.unregister();
})()));
