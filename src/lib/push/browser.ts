'use client';

export interface BrowserPushCapabilities {
  supported: boolean;
  isSecureContext: boolean;
  isIosSafariNotInstalled: boolean;
  permission: NotificationPermission | 'unsupported';
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function detectBrowserPushCapabilities(): BrowserPushCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      isSecureContext: false,
      isIosSafariNotInstalled: false,
      permission: 'unsupported',
    };
  }

  const ua = navigator.userAgent || '';
  const isIos = /iphone|ipad|ipod/i.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  const isIosSafariNotInstalled = isIos && !isStandalone;

  const hasApis =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  return {
    supported: hasApis && window.isSecureContext,
    isSecureContext: Boolean(window.isSecureContext),
    isIosSafariNotInstalled,
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
  };
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Mobile browser';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'Android browser';
  if (/iphone/i.test(ua)) return 'iPhone Safari PWA';
  if (/ipad/i.test(ua)) return 'iPad Safari PWA';
  if (/windows/i.test(ua)) return 'Windows desktop';
  if (/macintosh/i.test(ua)) return 'Mac desktop';
  if (/linux/i.test(ua)) return 'Linux desktop';
  return 'Web browser';
}

export async function getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing) return existing;
    return await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  } catch {
    return null;
  }
}

export async function getCurrentBrowserPushSubscription(): Promise<PushSubscription | null> {
  const reg = await getActiveServiceWorkerRegistration();
  if (!reg?.pushManager) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeBrowserToPush(
  publicVapidKey: string
): Promise<
  | {
      ok: true;
      subscription: PushSubscription;
      endpoint: string;
      p256dh: string;
      auth: string;
    }
  | { ok: false; error: string }
> {
  if (!publicVapidKey || publicVapidKey.trim().length < 20) {
    return {
      ok: false,
      error:
        'Push notifications are not configured on this server yet (missing public VAPID key).',
    };
  }

  const caps = detectBrowserPushCapabilities();
  if (!caps.supported) {
    if (caps.isIosSafariNotInstalled) {
      return {
        ok: false,
        error:
          'On iPhone/iPad, tap Share → Add to Home Screen first, then open GBEMIDEBE from your Home Screen to enable push alerts.',
      };
    }
    return {
      ok: false,
      error:
        'This browser does not support background Web Push notifications. Use Chrome, Edge, Firefox, or Safari 16.4+ installed to your Home Screen.',
    };
  }

  const reg = await getActiveServiceWorkerRegistration();
  if (!reg?.pushManager) {
    return {
      ok: false,
      error:
        'Service worker is not ready yet. Reload the page and try enabling notifications again.',
    };
  }

  // Wait until service worker is active so pushManager.subscribe succeeds reliably
  const readyReg = await navigator.serviceWorker.ready;

  try {
    let sub = await readyReg.pushManager.getSubscription();
    if (!sub) {
      const appServerKey = urlBase64ToUint8Array(publicVapidKey.trim());
      sub = await readyReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey.buffer as ArrayBuffer,
      });
    }

    const json = sub.toJSON();
    const endpoint = json.endpoint ?? sub.endpoint;
    const p256dh = json.keys?.p256dh ?? '';
    const auth = json.keys?.auth ?? '';

    if (!endpoint || !p256dh || !auth) {
      return {
        ok: false,
        error:
          'Browser returned an incomplete push subscription. Try removing and re-enabling notifications.',
      };
    }

    return {
      ok: true,
      subscription: sub,
      endpoint,
      p256dh,
      auth,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Could not register this device for push notifications.',
    };
  }
}

export async function unsubscribeBrowserFromPush(): Promise<string | null> {
  const sub = await getCurrentBrowserPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    // Still return endpoint so server can delete the record
  }
  return endpoint;
}
