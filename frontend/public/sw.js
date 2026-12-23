/* 页面关掉以后接收个人助理推送。页面还开着时交给桌面自己的通知，避免弹两次。 */
self.addEventListener('push', (event) => {
  let payload = { title: '个人助理', body: '', sessionId: '' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    payload.body = event.data ? event.data.text() : '';
  }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length > 0) return;
    await self.registration.showNotification(payload.title || '个人助理', {
      body: payload.body || '',
      data: { sessionId: payload.sessionId || '' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const sessionId = event.notification.data && event.notification.data.sessionId;
  const target = sessionId ? `/app?chatSession=${encodeURIComponent(sessionId)}` : '/app';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        client.postMessage({ type: 'open-chat-session', sessionId: sessionId || '' });
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
