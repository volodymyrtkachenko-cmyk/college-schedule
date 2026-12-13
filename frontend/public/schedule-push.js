// Remove legacy shared response caches after moving authenticated reads to NetworkOnly.
self.addEventListener("activate", event => {
  event.waitUntil(Promise.all(["api-schedule", "api-classroom"].map(name => caches.delete(name))));
});

self.addEventListener("push", event => {
  if (!event.data) return;
  const { body, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification("Розклад ДФКР", {
    body, tag, lang: "uk", icon: "/icon-192.png",
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const home = windows.find(client => new URL(client.url).pathname === "/");
    if (home) {
      home.postMessage({ type: "refresh-schedule" });
      return home.focus();
    }
    return self.clients.openWindow("/");
  })());
});
