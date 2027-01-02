'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Send,
  ShieldAlert,
  Smartphone,
  Trash2,
} from 'lucide-react';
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

export interface RiderPushStatusSummary {
  vapidConfigured: boolean;
  publicVapidKey: string;
  activeSubscriptionCount: number;
  subscriptions: Array<{
    id: string;
    endpoint: string;
    deviceLabel: string | null;
    lastSeenAt: string;
    lastSuccessAt: string | null;
  }>;
  pushNotificationsConfirmedAt: string | null;
  pushNotificationsReady: boolean;
  pendingChallenge: {
    id: string;
    sentAt: string;
    expiresAt: string;
  } | null;
}

interface RiderNotificationSetupCardProps {
  /** Compact mode for Dashboard banner vs full settings card in Profile */
  mode?: 'dashboard' | 'settings';
  onStatusChange?: (status: RiderPushStatusSummary) => void;
  /** Optional challenge ID passed from notification click query param */
  initialChallengeId?: string | null;
}

export function RiderNotificationSetupCard({
  mode = 'dashboard',
  onStatusChange,
  initialChallengeId = null,
}: RiderNotificationSetupCardProps) {
  const [caps, setCaps] = useState<BrowserPushCapabilities>({
    supported: true,
    isSecureContext: true,
    isIosSafariNotInstalled: false,
    permission: 'default',
  });
  const [status, setStatus] = useState<RiderPushStatusSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyStep, setBusyStep] = useState<
    null | 'subscribe' | 'test' | 'confirm' | 'remove'
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeChallengeId, setActiveChallengeId] = useState<string | null>(
    initialChallengeId
  );
  const [livePushDetected, setLivePushDetected] = useState(false);
  const [currentDeviceEndpoint, setCurrentDeviceEndpoint] = useState<
    string | null
  >(null);

  const loadStatus = useCallback(async () => {
    try {
      setCaps(detectBrowserPushCapabilities());
      const [res, browserSub] = await Promise.all([
        fetch('/api/rider/notifications/status', { cache: 'no-store' }),
        getCurrentBrowserPushSubscription(),
      ]);
      setCurrentDeviceEndpoint(browserSub?.endpoint ?? null);
      if (!res.ok) return;
      const data = (await res.json()) as RiderPushStatusSummary;
      setStatus(data);
      onStatusChange?.(data);
      if (data.pendingChallenge?.id) {
        setActiveChallengeId((prev) => prev ?? data.pendingChallenge?.id ?? null);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Listen for Service Worker live delivery/click events for the test alert
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    const handleSwMessage = (event: MessageEvent) => {
      const msg = event.data as {
        type?: string;
        eventType?: string;
        challengeId?: string | null;
      } | null;
      if (!msg) return;
      if (
        (msg.type === 'GBEMIDEBE_PUSH_RECEIVED' ||
          msg.type === 'GBEMIDEBE_NOTIFICATION_CLICK') &&
        msg.eventType === 'rider_test_alert'
      ) {
        setLivePushDetected(true);
        if (msg.challengeId) {
          setActiveChallengeId(msg.challengeId);
        }
        setNotice(
          'Test push alert arrived on this device! Tap "I received the test alert" below to finish verification.'
        );
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, []);

  async function handleEnableAndRegisterDevice() {
    setBusyStep('subscribe');
    setError(null);
    setNotice(null);

    try {
      const freshCaps = detectBrowserPushCapabilities();
      setCaps(freshCaps);

      if (!freshCaps.supported) {
        setError(
          freshCaps.isIosSafariNotInstalled
            ? 'On iPhone/iPad, install GBEMIDEBE to your Home Screen first (Safari → Share → Add to Home Screen), then open the installed app to enable notifications.'
            : 'Background push notifications are not supported by this browser. Open GBEMIDEBE in Chrome, Edge, Firefox, or Safari 16.4+ installed to your Home Screen.'
        );
        return;
      }

      if (!status?.vapidConfigured || !status.publicVapidKey) {
        setError(
          'Push notifications are not configured on the server yet (missing VAPID keys). You cannot go Free until server push keys are active.'
        );
        return;
      }

      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
        setCaps(detectBrowserPushCapabilities());
      }

      if (permission !== 'granted') {
        setError(
          'Notification permission was blocked. Open your browser site settings for GBEMIDEBE, set Notifications to Allow, reload, and try again.'
        );
        return;
      }

      const subResult = await subscribeBrowserToPush(status.publicVapidKey);
      if (!subResult.ok) {
        setError(subResult.error);
        return;
      }

      const res = await fetch('/api/push/subscriptions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
          'X-Zogbem-Portal': 'rider',
        },
        body: JSON.stringify({
          portal: 'rider',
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
        setError(data.error || 'Could not register this device for push alerts.');
        return;
      }

      setCurrentDeviceEndpoint(subResult.endpoint);
      setNotice(
        'Device registered for background push alerts. Next, send and confirm a real test alert below.'
      );
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not enable push notifications.'
      );
    } finally {
      setBusyStep(null);
    }
  }

  async function handleSendTestAlert() {
    setBusyStep('test');
    setError(null);
    setNotice(null);
    setLivePushDetected(false);

    try {
      const res = await fetch('/api/rider/notifications/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({}),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not send test push notification.');
        await loadStatus();
        return;
      }

      if (typeof data.challengeId === 'string') {
        setActiveChallengeId(data.challengeId);
      }
      setNotice(
        data.message ||
          'Test push alert sent! Check your phone notification tray, then confirm receipt below.'
      );
      await loadStatus();
    } catch {
      setError('Network error while sending test alert.');
    } finally {
      setBusyStep(null);
    }
  }

  async function handleConfirmReceipt() {
    const challengeId = activeChallengeId ?? status?.pendingChallenge?.id ?? null;
    if (!challengeId) {
      setError('Send a test alert first before confirming receipt.');
      return;
    }

    setBusyStep('confirm');
    setError(null);
    setNotice(null);

    try {
      const res = await fetch('/api/rider/notifications/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ challengeId }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not confirm test alert.');
        return;
      }

      setActiveChallengeId(null);
      setLivePushDetected(false);
      setNotice(
        data.message ||
          'Notifications verified! You can now switch to Free mode.'
      );
      await loadStatus();
    } catch {
      setError('Network error while confirming test alert.');
    } finally {
      setBusyStep(null);
    }
  }

  async function handleRemoveCurrentDevice() {
    setBusyStep('remove');
    setError(null);
    setNotice(null);

    try {
      const endpoint =
        (await unsubscribeBrowserFromPush()) ?? currentDeviceEndpoint;
      if (endpoint) {
        await fetch('/api/push/subscriptions', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
            'X-Zogbem-Portal': 'rider',
          },
          body: JSON.stringify({
            portal: 'rider',
            endpoint,
          }),
        });
      }
      setCurrentDeviceEndpoint(null);
      setActiveChallengeId(null);
      setNotice(
        'Push subscription removed from this device. Complete setup again before going Free.'
      );
      await loadStatus();
    } catch {
      setError('Could not remove push subscription from this device.');
    } finally {
      setBusyStep(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded-xl border border-hairline bg-surface p-4 text-xs text-ink-muted">
        Checking rider push notification setup…
      </div>
    );
  }

  const isConfirmed = Boolean(status?.pushNotificationsReady);
  const hasRegisteredDevice = (status?.activeSubscriptionCount ?? 0) > 0;
  const effectiveChallengeId =
    activeChallengeId ?? status?.pendingChallenge?.id ?? null;

  // Compact confirmed bar on dashboard so we don't clutter active riders
  if (mode === 'dashboard' && isConfirmed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-status-success-border bg-status-success-soft/70 px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-status-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="font-semibold">
            Background ride alerts verified ({status?.activeSubscriptionCount}{' '}
            {status?.activeSubscriptionCount === 1 ? 'device' : 'devices'})
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleSendTestAlert()}
          disabled={busyStep !== null}
          className="font-semibold text-brand-navy underline-offset-2 hover:underline disabled:opacity-50"
        >
          {busyStep === 'test' ? 'Sending test…' : 'Send test alert'}
        </button>
      </div>
    );
  }

  return (
    <div
      className={`rounded-2xl border p-4 sm:p-5 ${
        isConfirmed
          ? 'border-status-success-border bg-surface'
          : 'border-brand-amber/40 bg-brand-cream/60'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {isConfirmed ? (
              <Bell
                className="h-4 w-4 shrink-0 text-status-success"
                aria-hidden="true"
              />
            ) : (
              <ShieldAlert
                className="h-4 w-4 shrink-0 text-brand-amber"
                aria-hidden="true"
              />
            )}
            <h3 className="text-sm font-extrabold text-brand-navy">
              {isConfirmed
                ? 'Background Ride Alerts Active'
                : 'Required: Set Up & Test Ride Alerts Before Going Free'}
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">
            Customers rely on quick okada responses. Background Web Push alerts
            wake your notification tray when new ride requests, counteroffer
            acceptances, or cancellations arrive while the app is in the
            background.
          </p>
        </div>

        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${
            isConfirmed
              ? 'bg-status-success-soft text-status-success'
              : 'bg-status-warning-soft text-status-warning'
          }`}
        >
          {isConfirmed ? 'Verified' : 'Setup required'}
        </span>
      </div>

      {/* Environment / Browser Remediation Notices */}
      {!status?.vapidConfigured && (
        <div className="mt-3">
          <StatusIndicator
            tone="warning"
            label="Server push keys not yet configured"
            detail="VAPID credentials are missing in server environment variables. Going Free stays blocked until background push is enabled."
          />
        </div>
      )}

      {!caps.supported && (
        <div className="mt-3 rounded-xl border border-status-danger-border bg-status-danger-soft p-3 text-xs text-status-danger">
          <p className="flex items-center gap-1.5 font-bold">
            <BellOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {caps.isIosSafariNotInstalled
                ? 'Install to iPhone Home Screen first'
                : 'Browser does not support Web Push'}
            </span>
          </p>
          <p className="mt-1 leading-relaxed">
            {caps.isIosSafariNotInstalled
              ? 'Apple iOS requires adding GBEMIDEBE to your Home Screen (Safari → Share → Add to Home Screen) and opening it from the home-screen icon before push notifications can be enabled.'
              : 'Open GBEMIDEBE in Chrome, Edge, Firefox, or Safari 16.4+ installed as an app to receive background ride alerts.'}
          </p>
        </div>
      )}

      {caps.supported && caps.permission === 'denied' && (
        <div className="mt-3 rounded-xl border border-status-danger-border bg-status-danger-soft p-3 text-xs text-status-danger">
          <p className="flex items-center gap-1.5 font-bold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Notification permission is blocked</span>
          </p>
          <p className="mt-1 leading-relaxed">
            Tap the lock / site-settings icon in your browser address bar, allow
            <strong> Notifications</strong> for GBEMIDEBE, reload the page, and
            retry setup.
          </p>
        </div>
      )}

      {/* Guided 3-step checklist */}
      <ol className="mt-4 space-y-2.5 text-xs">
        <li className="flex items-start gap-2.5 rounded-xl border border-hairline bg-surface p-3">
          <span
            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
              hasRegisteredDevice
                ? 'bg-status-success text-white'
                : 'bg-brand-navy text-white'
            }`}
          >
            {hasRegisteredDevice ? '✓' : '1'}
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <div>
              <p className="font-bold text-brand-navy">
                Allow notifications &amp; register this device
              </p>
              <p className="text-ink-muted">
                {hasRegisteredDevice
                  ? `${status?.activeSubscriptionCount} active device ${
                      status?.activeSubscriptionCount === 1
                        ? 'subscription'
                        : 'subscriptions'
                    } saved.`
                  : 'Tap the button below to grant notification permission and register this phone.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={hasRegisteredDevice ? 'secondary' : 'accent'}
                size="sm"
                disabled={
                  busyStep !== null ||
                  !caps.supported ||
                  !status?.vapidConfigured ||
                  caps.permission === 'denied'
                }
                onClick={() => void handleEnableAndRegisterDevice()}
              >
                <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {busyStep === 'subscribe'
                    ? 'Registering…'
                    : hasRegisteredDevice
                      ? 'Re-sync This Device'
                      : 'Enable Ride Alerts'}
                </span>
              </Button>
            </div>
          </div>
        </li>

        <li className="flex items-start gap-2.5 rounded-xl border border-hairline bg-surface p-3">
          <span
            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
              effectiveChallengeId || isConfirmed
                ? 'bg-status-success text-white'
                : 'bg-brand-navy text-white'
            }`}
          >
            {effectiveChallengeId || isConfirmed ? '✓' : '2'}
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <div>
              <p className="font-bold text-brand-navy">
                Send a real server test alert
              </p>
              <p className="text-ink-muted">
                GBEMIDEBE sends a genuine Web Push alert to your device to
                verify end-to-end delivery. Sending alone does not confirm
                setup.
              </p>
            </div>
            <Button
              variant={
                hasRegisteredDevice && !effectiveChallengeId && !isConfirmed
                  ? 'accent'
                  : 'secondary'
              }
              size="sm"
              disabled={
                busyStep !== null ||
                !hasRegisteredDevice ||
                !status?.vapidConfigured
              }
              onClick={() => void handleSendTestAlert()}
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {busyStep === 'test'
                  ? 'Sending Test Alert…'
                  : 'Send Test Ride Alert'}
              </span>
            </Button>
          </div>
        </li>

        <li className="flex items-start gap-2.5 rounded-xl border border-hairline bg-surface p-3">
          <span
            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
              isConfirmed
                ? 'bg-status-success text-white'
                : 'bg-brand-navy text-white'
            }`}
          >
            {isConfirmed ? '✓' : '3'}
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <div>
              <p className="font-bold text-brand-navy">
                Confirm you received the test alert
              </p>
              <p className="text-ink-muted">
                {isConfirmed && status?.pushNotificationsConfirmedAt
                  ? `Confirmed on ${new Date(
                      status.pushNotificationsConfirmedAt
                    ).toLocaleString('en-NG')}. You are eligible to go Free.`
                  : livePushDetected
                    ? 'Test alert detected on this device! Confirm below to unlock Free mode.'
                    : effectiveChallengeId
                      ? 'Once you see the "GBEMIDEBE Test Ride Alert" notification on your phone, tap confirm below.'
                      : 'Complete Steps 1 and 2 first, then confirm receipt of the notification.'}
              </p>
            </div>

            {!isConfirmed && (
              <Button
                variant="accent"
                size="sm"
                disabled={busyStep !== null || !effectiveChallengeId}
                onClick={() => void handleConfirmReceipt()}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {busyStep === 'confirm'
                    ? 'Confirming…'
                    : 'I Received the Test Alert'}
                </span>
              </Button>
            )}
          </div>
        </li>
      </ol>

      {error && (
        <div className="mt-3">
          <StatusIndicator tone="danger" label={error} />
        </div>
      )}

      {notice && !error && (
        <div className="mt-3">
          <StatusIndicator tone="success" label={notice} />
        </div>
      )}

      {mode === 'settings' && hasRegisteredDevice && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3 text-xs text-ink-muted">
          <span>
            Active devices: <strong>{status?.activeSubscriptionCount}</strong>
          </span>
          <button
            type="button"
            onClick={() => void handleRemoveCurrentDevice()}
            disabled={busyStep !== null}
            className="inline-flex items-center gap-1 font-semibold text-status-danger hover:underline disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {busyStep === 'remove'
                ? 'Removing…'
                : 'Remove this device'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
