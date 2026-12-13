/* Golden Valley Heights PWA & Background Push Notification Service Worker */
const CACHE_NAME = "gvh-society-v3";
const APP_SHELL = ["./index.html", "./styles.css", "./app.js", "./manifest.json"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(APP_SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});

/* Background Push Notification Handler (Android Chrome, iOS 16.4+ PWA & Desktop) */
self.addEventListener("push", event => {
  let title = "Golden Valley Heights Society";
  let body = "You have a new society notification.";
  let data = {};
  try {
    const payload = event.data ? event.data.json() : {};
    const notif = payload.notification || payload.data || {};
    title = notif.title || title;
    body = notif.body || body;
    data = payload.data || {};
  } catch (e) {
    if (event.data) body = event.data.text();
  }

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "./Header.jpg",
      badge: "./Header.jpg",
      vibrate: [200, 100, 200],
      requireInteraction: true,
      data
    })
  );
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if ("focus" in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow("./index.html");
    })
  );
});
