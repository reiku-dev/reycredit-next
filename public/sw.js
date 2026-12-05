/**
 * Rey Credit service worker.
 *
 * 1. fetch: a plain pass-through. It exists so Chrome/Android considers the site "installable" (that needs a
 *    registered worker with a fetch handler). It deliberately caches nothing, so API calls to /api/rpc always
 *    get fresh data.
 * 2. push: shows the notification the server sent (statement, due reminder, new loan, payment, ...), even when
 *    the site is closed. Tapping it opens the portal.
 */
self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", (event) => {
  event.respondWith(fetch(event.request));
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch (e) { data = { body: event.data ? event.data.text() : "" }; }
  const title = String(data.title || "Rey Credit");
  event.waitUntil(self.registration.showNotification(title, {
    body: String(data.body || ""),
    icon: "/icons/icon-192.png",
    badge: "/icons/favicon-32.png",
    // Same tag = the newer notification replaces the older one instead of stacking up.
    tag: String(data.tag || "rey-credit"),
    renotify: true,
    data: { url: typeof data.url === "string" ? data.url : "/portal" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Only ever open a page on this site, whatever the payload says.
  let target = new URL("/portal", self.location.origin);
  try {
    const wanted = new URL((event.notification.data && event.notification.data.url) || "/portal", self.location.origin);
    if (wanted.origin === self.location.origin) target = wanted;
  } catch (e) { /* keep /portal */ }
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) {
      if (new URL(c.url).origin !== self.location.origin) continue;
      await c.focus();
      if ("navigate" in c && new URL(c.url).pathname !== target.pathname) { try { await c.navigate(target.href); } catch (e) { /* stay */ } }
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});

// The browser can rotate a subscription on its own; quietly register the new one so notifications keep coming.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    try {
      const old = event.oldSubscription;
      const key = old && old.options && old.options.applicationServerKey;
      if (!key) return;
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await fetch("/api/rpc", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fn: "savePushSubscription", args: ["", sub.toJSON(), "service-worker"] }),
      });
    } catch (e) { /* the next time the portal opens it offers to turn notifications on again */ }
  })());
});
