/* Notifications only. Nothing is cached, so the admin is always the version on the server. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {}; try { m = e.data.json(); } catch { /* shown without its words: a browser may drop a device that shows nothing */ }
  e.waitUntil(self.registration.showNotification(m.title || "PEAR Admin", {
    body: m.body || "יש עדכון באדמין.", tag: m.tag, renotify: Boolean(m.tag), lang: "he", dir: "rtl",
    icon: "/app-icon-192.png", badge: "/app-badge.png", data: { url: m.url },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const hash = /^\/#([a-z]+)$/.exec(e.notification.data?.url || "")?.[1] || "home";
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return self.clients.openWindow("/#" + hash);
    open.postMessage({ open: hash });
    return open.focus();
  })());
});
