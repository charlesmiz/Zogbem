'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, CheckCircle2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import {
  detectBrowserPushCapabilities,
  detectDeviceLabel,
  getCurrentBrowserPushSubscription,
  subscribeBrowserToPush,
  unsubscribeBrowserFromPush,
  type BrowserPushCapabilities,
} from '@/lib/push/browser';

interface CustomerPushOptInCardProps {
  sessionAuthenticated: boolean;
}

export function CustomerPushOptInCard({
  sessionAuthenticated,
}: CustomerPushOptInCardProps) {
  const [caps, setCaps] = useState<BrowserPushCapabilities>({
    supported: true,
    isSecureContext: true,
    isIosSafariNotInstalled: false,
    permission: 'default',
  });
  const [vapidConfigured, setVapidConfigured] = useState(false);
  const [publicVapidKey, setPublicVapidKey] = useState('');
  const [activeCount, setActiveCount] = useState(0);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);

  const loadSubscriptions = useCallback(async () => {
    setCaps(detectBrowserPushCapabilities());
    if (!sessionAuthenticated) {
      setActiveCount(0);
      return;
    }

    setLoading(true);
    try {
      const [res, browserSub] = await Promise.all([
        fetch('/api/push/subscriptions?portal=customer', {
          cache: 'no-store',
          headers: { 'X-Zogbem-Portal': 'customer' },
        }),
        getCurrentBrowserPushSubscription(),
      ]);
      setCurrentEndpoint(browserSub?.endpoint ?? null);
      if (!res.ok) return;
      const data = await res.json();
      setVapidConfigured(Boolean(data.vapidConfigured));
      setPublicVapidKey(
        typeof data.publicVapidKey === 'string' ? data.publicVapidKey : ''
      );
      setActiveCount(
        Array.isArray(data.subscriptions) ? data.subscriptions.length : 0
      );
    } catch {
      // Optional feature — never block customer experience
    } finally {
      setLoading(false);
    }
  }, [sessionAuthenticated]);

  useEffect(() => {
    void loadSubscriptions();
  }, [loadSubscriptions]);

  async function handleEnable() {
    setBusy(true);
    setFeedback(null);
    try {
      const freshCaps = detectBrowserPushCapabilities();
      setCaps(freshCaps);

      if (!freshCaps.supported) {
        setFeedback({
          tone: 'warning',
          message: freshCaps.isIosSafariNotInstalled
            ? 'On iPhone/iPad, add GBEMIDEBE to your Home Screen first (Safari → Share → Add to Home Screen) to turn on push alerts. Live in-app updates still work normally.'
            : 'This browser does not support background push alerts. Live in-app ride updates still work normally.',
        });
        return;
      }

      if (!vapidConfigured || !publicVapidKey) {
        setFeedback({
          tone: 'warning',
          message:
            'Background push alerts are not enabled on this server yet. Live in-app ride updates still work normally.',
        });
        return;
      }

      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
        setCaps(detectBrowserPushCapabilities());
      }

      if (permission !== 'granted') {
        setFeedback({
          tone: 'warning',
          message:
            'Notifications were not allowed. You can still book rides normally — live in-app updates remain active.',
        });
        return;
      }

      const subResult = await subscribeBrowserToPush(publicVapidKey);
      if (!subResult.ok) {
        setFeedback({ tone: 'danger', message: subResult.error });
        return;
      }

      const res = await fetch('/api/push/subscriptions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
          'X-Zogbem-Portal': 'customer',
        },
        body: JSON.stringify({
          portal: 'customer',
          endpoint: subResult.endpoint,
          keys: {
            p256dh: subResult.p256dh,
            auth: subResult.auth,
          },
          deviceLabel: detectDeviceLabel(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          tone: 'danger',
          message: data.error || 'Could not enable ride notifications.',
        });
        return;
      }

      setCurrentEndpoint(subResult.endpoint);
      setFeedback({
        tone: 'success',
        message:
          'Ride notifications enabled! You will be alerted when a rider sends a counteroffer, confirms your fare, heads to pickup, or arrives.',
      });
      await loadSubscriptions();
    } catch {
      setFeedback({
        tone: 'danger',
        message: 'Could not enable background push alerts right now.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    setBusy(true);
    setFeedback(null);
    try {
      const endpoint =
        (await unsubscribeBrowserFromPush()) ?? currentEndpoint;
      if (endpoint) {
        await fetch('/api/push/subscriptions', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
            'X-Zogbem-Portal': 'customer',
          },
          body: JSON.stringify({
            portal: 'customer',
            endpoint,
          }),
        });
      }
      setCurrentEndpoint(null);
      setFeedback({
        tone: 'success',
        message:
          'Background notifications turned off for this device. In-app live updates remain active.',
      });
      await loadSubscriptions();
    } catch {
      setFeedback({
        tone: 'danger',
        message: 'Could not remove notification subscription.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {activeCount > 0 ? (
              <Bell className="h-4 w-4 text-status-success" aria-hidden="true" />
            ) : (
              <Bell className="h-4 w-4 text-brand-amber" aria-hidden="true" />
            )}
            <h3 className="text-sm font-bold text-brand-navy">
              Ride Status Notifications (Optional)
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">
            Get notified even if you switch apps when a rider sends a
            counteroffer, confirms your ride, starts heading to pickup, or
            arrives. Booking works normally even if you skip this.
          </p>
        </div>

        {activeCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-status-success-soft px-2.5 py-1 text-[11px] font-semibold text-status-success">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Enabled
          </span>
        )}
      </div>

      {!sessionAuthenticated ? (
        <p className="text-xs text-ink-muted">
          Start or save your guest session above first, then you can optionally
          enable background ride alerts on this device.
        </p>
      ) : loading ? (
        <p className="text-xs text-ink-muted">Checking notification settings…</p>
      ) : !caps.supported ? (
        <p className="flex items-center gap-1.5 text-xs text-ink-muted">
          <BellOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {caps.isIosSafariNotInstalled
              ? 'Install GBEMIDEBE to your iPhone Home Screen to turn on background push alerts. In-app updates still work normally.'
              : 'Background push is not supported in this browser; live in-app updates remain active.'}
          </span>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={activeCount > 0 ? 'secondary' : 'accent'}
            size="sm"
            disabled={busy || caps.permission === 'denied'}
            onClick={() => void handleEnable()}
          >
            <Bell className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {busy
                ? 'Updating…'
                : activeCount > 0
                  ? 'Re-sync Notifications'
                  : 'Enable Ride Alerts'}
            </span>
          </Button>

          {activeCount > 0 && (
            <button
              type="button"
              onClick={() => void handleDisable()}
              disabled={busy}
              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold text-ink-muted hover:text-status-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Turn off on this device</span>
            </button>
          )}
        </div>
      )}

      {feedback && (
        <StatusIndicator tone={feedback.tone} label={feedback.message} />
      )}
    </div>
  );
}
