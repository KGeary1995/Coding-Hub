// Trace phone app service worker: shows alerts Trace sends when a channel needs the person or a bot has news, and opens
// that channel (or the Bots page at that bot) when one is tapped. It also keeps a copy of the app itself (never anything
// from /api/), loaded from the computer whenever it answers, so the app still opens while that computer is off and can
// reach the person's other computer.
const SHELL = 'trace-shell-v1';
/** A computer that is off or asleep can leave a request unanswered rather than refuse it: past this, the saved copy opens. */
const NETWORK_MS = 3000;
/** Kept beside the app while its computer left the last request unanswered: the next start then waits only this long for it. */
const AWAY = '/trace-away'; const AWAY_MS = 300;
self.addEventListener('fetch', (event) => {
  const request = event.request; const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const key = request.mode === 'navigate' ? '/' : request;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL); const saved = await cache.match(key);
    // Files under /assets/ are named by their content and served as immutable: a saved one is right without asking,
    // also when the page shown is an older one whose files an update removed from the computer.
    if (saved && url.pathname.startsWith('/assets/')) return saved;
    const away = await cache.match(AWAY); const network = fetch(request);
    if (away) event.waitUntil(network.then(() => cache.delete(AWAY)).catch(() => {}));
    if (!saved) { const response = await network.catch(() => Response.error()); if (response.ok) event.waitUntil(keep(cache, key, response.clone(), false).catch(() => {})); return response; }
    let late = false;
    const response = await Promise.race([network.catch(() => null), new Promise((resolve) => setTimeout(() => { late = true; resolve(null); }, away ? AWAY_MS : NETWORK_MS))]);
    if (response && response.status < 500) { if (response.ok) event.waitUntil(keep(cache, key, response.clone(), false).catch(() => {})); return response; }
    // Not kept (the phone's storage is full): the saved app opens all the same.
    if (late && !away) { await cache.put(AWAY, new Response('1')).catch(() => {}); event.waitUntil(network.then(() => cache.delete(AWAY)).catch(() => {})); }
    // No answer in time or none at all, or the computer is on but Trace is not answering (Tailscale serve replies 502
    // while Trace is closed or starting): open the saved app, which can then reach the person's other computer. A later
    // answer is still saved, so the next start has the newest app.
    event.waitUntil(network.then((answer) => answer.ok ? keep(cache, key, answer, true) : undefined).catch(() => {}));
    return saved;
  })());
});
/** The scripts, styles and other files an app page names (`/assets/…`). */
const named = (html) => new Set([...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((match) => '/' + match[1]));
/**
 * Saves an answer for the next start. A page the browser was not given (the saved one was shown) never loaded its
 * files, so they are saved first; if one cannot be, the saved page and its files stay as they were.
 */
async function keep(cache, key, response, unseen) {
  if (key !== '/') return cache.put(key, response);
  const used = named(await response.clone().text());
  if (unseen) for (const path of used) if (!await cache.match(path)) { const file = await fetch(path); if (!file.ok) return; await cache.put(path, file); }
  // Only a new page (an update) prunes: the same page again keeps the files it loads later (the terminal and the chat,
  // loaded when a channel opens), which it does not name, so the app opens a channel while the computer is off.
  const before = await cache.match('/'); const same = before ? sameSet(named(await before.text()), used) : false;
  await cache.put('/', response); if (!same) await prune(cache, used);
}
const sameSet = (a, b) => a.size === b.size && [...a].every((item) => b.has(item));
/** Each update ships new hashed files: once a new app page is saved, forget saved assets it no longer uses. */
async function prune(cache, used) {
  // Scripts and styles only: fonts are named in the styles, not the page, and change rarely.
  for (const request of await cache.keys()) { const path = new URL(request.url).pathname; if (/^\/assets\/.+\.(js|css)$/.test(path) && !used.has(path)) await cache.delete(request); }
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch { message = { title: 'Trace', body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(message.title || 'Trace', {
    body: message.body || '', tag: message.tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { sessionId: message.sessionId || null, view: message.view === 'bots' || message.view === 'assistants' ? message.view : null, botId: typeof message.botId === 'string' ? message.botId : null },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {}; const sessionId = data.sessionId;
  // A bot's alert opens the Bots page (docs/bots.md, section 14), at its bot when it is about one.
  // What an assistant asks opens over the channels, with its answers.
  const assistants = data.view === 'assistants'; const bots = data.view === 'bots'; const botId = bots && data.botId ? data.botId : null;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) { client.postMessage(assistants ? { view: 'assistants' } : bots ? { view: 'bots', botId } : { open: sessionId }); return client.focus(); }
    return self.clients.openWindow(assistants ? '/#assistants' : bots ? `/#bots${botId ? `=${encodeURIComponent(botId)}` : ''}` : sessionId ? `/#channel=${encodeURIComponent(sessionId)}` : '/');
  })());
});
