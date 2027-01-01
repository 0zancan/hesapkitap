// Pages always come from the network so updates show up at once; offline.html is the fallback.
const CACHE = "hesapkitap-offline-v3";

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add("offline.html")));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith("hesapkitap-") && key !== CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  // A text shared from another app is kept on the device; only the page that opens next reads it.
  if (event.request.method === "POST" && new URL(event.request.url).searchParams.has("share")) {
    event.respondWith(receiveSharedText(event.request));
    return;
  }
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => caches.match("offline.html")));
});

async function receiveSharedText(request) {
  const form = await request.formData();
  const text = [form.get("title"), form.get("text")].filter(Boolean).join(" ");
  const cache = await caches.open("shared-text");
  await cache.put("text", new Response(text));
  return Response.redirect("./", 303);
}

self.addEventListener("push", event => {
  const { title, body, tag, view } = event.data?.json().data || {};
  if (!title) return;
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    icon: "icons/icon-192.png",
    badge: "icons/badge-96.png",
    data: { view }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL(`./#${event.notification.data?.view || "dashboard"}`, self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: "window" }).then(async windows => {
    const open = windows.find(client => client.url.startsWith(self.registration.scope));
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    return open.navigate(url);
  }));
});
