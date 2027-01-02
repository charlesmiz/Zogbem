/* eslint-disable no-restricted-globals */
/**
 * GBEMIDEBE Service Worker (Phase 1 Operational Reliability)
 *
 * Security & privacy invariants:
 *   1. Caches ONLY public static application assets and the lightweight /offline shell.
 *   2. NEVER caches /api/* responses, authenticated HTML pages (/ride, /rider, /admin),
 *      Supabase auth/REST/realtime requests, session cookies, or private ride data.
 *   3. Safe update lifecycle: does NOT blindly skipWaiting() mid-ride; waits for
 *      explicit `{ type: 'SKIP_WAITING' }` message from the client update prompt.
 *   4. Background Web Push: renders minimal privacy-safe notifications and restricts
 *      notificationclick navigation strictly to same-origin relative paths.
 */

const STATIC_CACHE_VERSION = 'gbemidebe-static-v1';
const OFFLINE_SHELL_URL = '/offline';

const PRECACHE_STATIC_URLS = [
  OFFLINE_SHELL_URL,
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/images/logo.png',
  '/favicon-32x32.png',
  '/apple-touch-icon.png',
];

function isCacheableStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  const pathname = url.pathname;
  if (pathname.startsWith('/api/')) return false;
  if (pathname === '/sw.js') return false;
  if (pathname === OFFLINE_SHELL_URL) return true;
  if (pathname.startsWith('/_next/static/')) return true;
  if (pathname.startsWith('/images/')) return true;
  if (
    pathname === '/manifest.webmanifest' ||
    pathname === '/pwa-192x192.png' ||
    pathname === '/pwa-512x512.png' ||
    pathname === '/pwa-maskable-512x512.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/favicon-32x32.png' ||
    pathname === '/favicon.ico' ||
    pathname === '/logo.png' ||
    pathname === '/logo.svg' ||
    pathname === '/logo-wordmark.svg'
  ) {
    return true;
  }
  return false;
}

function sanitizeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/';
  }
  return trimmed;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE_VERSION)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_STATIC_URLS.map((assetUrl) =>
            cache.add(new Request(assetUrl, { cache: 'reload' }))
          )
        )
      )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter(
              (name) =>
                name.startsWith('gbemidebe-static-') &&
                name !== STATIC_CACHE_VERSION
            )
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.headers.has('authorization')) return;

  // Navigation requests: network-first, NEVER cache live HTML, fall back to static /offline shell only
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(STATIC_CACHE_VERSION);
        const offlineFallback = await cache.match(OFFLINE_SHELL_URL);
        if (offlineFallback) return offlineFallback;
        return new Response(
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GBEMIDEBE — Offline</title></head><body style="font-family:sans-serif;background:#FFF6E9;color:#001231;padding:2rem;text-align:center"><h1>GBEMIDEBE is offline</h1><p>Reconnect to the internet to request or accept rides.</p></body></html>',
          {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }
        );
      })
    );
    return;
  }

  // Static application assets only: stale-while-revalidate
  if (!isCacheableStaticAsset(url)) return;

  event.respondWith(
    caches.open(STATIC_CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      const networkPromise = fetch(request)
        .then((response) => {
          if (
            response &&
            response.ok &&
            response.type === 'basic' &&
            !response.headers.get('set-cookie')
          ) {
            void cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const fresh = await networkPromise;
      return fresh || new Response('', { status: 504 });
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'GBEMIDEBE Update',
    body: 'Open GBEMIDEBE to view the latest ride activity.',
    url: '/',
    tag: 'gbemidebe-general',
    eventType: 'general',
    rideRequestId: null,
    challengeId: null,
    requireInteraction: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title:
            typeof parsed.title === 'string' && parsed.title.trim()
              ? parsed.title.trim().slice(0, 120)
              : payload.title,
          body:
            typeof parsed.body === 'string' && parsed.body.trim()
              ? parsed.body.trim().slice(0, 240)
              : payload.body,
          url: sanitizeNotificationUrl(parsed.url),
          tag:
            typeof parsed.tag === 'string' && parsed.tag.trim()
              ? parsed.tag.trim().slice(0, 80)
              : payload.tag,
          eventType:
            typeof parsed.eventType === 'string' ? parsed.eventType : 'general',
          rideRequestId:
            typeof parsed.rideRequestId === 'string'
              ? parsed.rideRequestId
              : null,
          challengeId:
            typeof parsed.challengeId === 'string' ? parsed.challengeId : null,
          requireInteraction: Boolean(parsed.requireInteraction),
        };
      }
    } catch {
      const text = event.data.text();
      if (text && text.trim()) {
        payload.body = text.trim().slice(0, 240);
      }
    }
  }

  const notificationOptions = {
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.tag,
    renotify: true,
    requireInteraction: payload.requireInteraction,
    data: {
      url: payload.url,
      eventType: payload.eventType,
      rideRequestId: payload.rideRequestId,
      challengeId: payload.challengeId,
    },
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, notificationOptions),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            client.postMessage({
              type: 'GBEMIDEBE_PUSH_RECEIVED',
              eventType: payload.eventType,
              rideRequestId: payload.rideRequestId,
              challengeId: payload.challengeId,
            });
          }
        }),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = (event.notification && event.notification.data) || {};
  const safePath = sanitizeNotificationUrl(data.url);
  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          try {
            const clientUrl = new URL(client.url);
            if (clientUrl.origin === self.location.origin) {
              client.postMessage({
                type: 'GBEMIDEBE_NOTIFICATION_CLICK',
                url: safePath,
                eventType: data.eventType || null,
                rideRequestId: data.rideRequestId || null,
                challengeId: data.challengeId || null,
              });
              if ('navigate' in client && clientUrl.pathname !== new URL(targetUrl).pathname) {
                return client.navigate(targetUrl).then(() => client.focus());
              }
              return client.focus();
            }
          } catch {
            // Fall through to openWindow
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
