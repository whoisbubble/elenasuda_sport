self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const reminderRoutes = new Set(["/#plans", "/#workouts"]);

self.addEventListener("push", (event) => {
  if (!event.data) return;
  const { title, body, url, tag } = event.data.json();
  if (!reminderRoutes.has(url)) return;
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, icon: "/icons/calendar-192.png", data: url,
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data;
  if (!reminderRoutes.has(target)) return;
  const url = new URL(target, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const window = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (window) {
      const updated = await window.navigate(url);
      if (updated) return updated.focus();
    }
    return self.clients.openWindow(url);
  })());
});
