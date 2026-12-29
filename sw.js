/* Retired service worker for the old Legacy Buyers address.
   Network-first navigation lets the browser update to the redirect pages.
   Caches and local storage are shared with other sites and are left untouched. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window' });
    await self.registration.unregister();
    for (const c of clients) {
      const p = new URL(c.url).pathname;
      if (p === '/legacy-buyers' || p.startsWith('/legacy-buyers/')) {
        const enquiry = p.startsWith('/legacy-buyers/signup');
        const u = new URL(c.url);
        const target = (enquiry ? '/seekers-cabinet/enquire/' : '/seekers-cabinet/') + u.search + u.hash;
        try { await c.navigate(target); } catch (err) {}
      }
    }
  })());
});
