self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function allowedTarget(url) {
  return typeof url === "string" && /^\/#(?:plans|workouts|health\/measure|chats\/[1-9]\d*|table\/[1-9]\d*\/[1-9]\d*)$/.test(url);
}

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload;
  try { payload = event.data.json(); } catch { return; }
  if (!payload || !allowedTarget(payload.url)) return;
  const { title, body, url, tag } = payload;
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, icon: "/icons/calendar-192.png", data: url,
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data;
  if (!allowedTarget(target)) return;
  const url = new URL(target, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const window = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (window) {
      try {
        const updated = await window.navigate(url);
        if (updated) return updated.focus();
      } catch {
        // Open a new app window when this client cannot be navigated.
      }
    }
    return self.clients.openWindow(url);
  })());
});
