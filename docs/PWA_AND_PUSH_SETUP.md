# GBEMIDEBE — Phase 1 PWA, Web Push, Wake Lock & 3-Minute GPS Setup Guide

## 1. Environment Variables & VAPID Key Generation

Generate a dedicated VAPID key pair once per environment (staging and production should use separate pairs). **Never commit real keys to Git or expose `VAPID_PRIVATE_KEY` in client code.**

```bash
npx web-push generate-vapid-keys
```

Set the resulting values in your hosting environment (e.g. Vercel Project Settings → Environment Variables):

| Variable | Exposure | Example / Format |
| --- | --- | --- |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Public (browser + server) | URL-safe Base64 public key from `web-push` |
| `VAPID_PRIVATE_KEY` | **Server-only secret** | URL-safe Base64 private key from `web-push` |
| `VAPID_SUBJECT` | **Server-only** | `mailto:support@your-domain.com` or `https://your-domain.com` |

---

## 2. Database Migrations to Apply (Review Before Executing)

Apply these forward-only migrations in order against your Supabase project after review:

1. `supabase/migrations/0018_rider_location_stale_three_minutes.sql`
   - Updates `public.app_config.rider_location_stale_minutes` from `10` to `3` and updates the fallback default in `assert_rider_live_marketplace_eligibility()`, `set_rider_availability()`, `get_my_rider_availability()`, and `process_marketplace_maintenance()`.
2. `supabase/migrations/0019_web_push_subscriptions_and_outbox.sql`
   - Adds `push_notifications_confirmed_at` and `push_notifications_confirmed_endpoint` to `public.riders` (existing approved riders start unconfirmed and must complete setup before going Free).
   - Creates `public.push_subscriptions` (owner-only RLS), `public.rider_push_test_challenges` (hashed server challenges), and `public.push_notification_outbox` (`service_role` only with atomic `claim_push_outbox_batch()`).
   - Enforces confirmed push setup + at least one active rider push subscription inside `public.set_rider_availability()`, `public.get_my_rider_availability()`, and `public.process_marketplace_maintenance()`.

*(Note: `supabase/proposed-migrations/0018_landmark_recognition_and_placards.sql` is unrelated to Phase 1 operational reliability and remains separate.)*

---

## 3. PWA Installation & Privacy Rules

- **Manifest:** Served at `/manifest.webmanifest` (`src/app/manifest.ts`) with `id: '/'`, `display: 'standalone'`, `#001231` theme color, `#FFF6E9` background color, `192x192`, `512x512`, and `512x512` maskable PNG icons derived from the official GBEMIDEBE logo.
- **Service Worker:** Served at `/sw.js` (`public/sw.js`) with `Cache-Control: no-cache, no-store, must-revalidate` and `Service-Worker-Allowed: /`.
  - Caches **public static assets and the `/offline` shell only**.
  - Strictly bypasses `/api/*`, authenticated HTML pages (`/ride`, `/rider`, `/admin`), `Authorization` headers, and cross-origin Supabase requests so private ride or session data is never cached.
  - Uses a safe update flow: waits for explicit user confirmation on the **"Update now"** banner before activating a new version.
- **Mobile Installation:**
  - **Android (Chrome / Edge / Samsung Internet):** Tap the in-app **Install App** button (or browser menu → *Install app*).
  - **iPhone / iPad (iOS Safari 16.4+):** Tap **Share → Add to Home Screen**, then launch GBEMIDEBE from the Home Screen icon. **iOS requires Home Screen installation before Web Push notifications can be enabled.**

---

## 4. Rider Notification Setup & Mandatory Test Alert

Approved riders must complete a 3-step verification before switching to **Free** mode (enforced in both `/api/rider/availability` and PostgreSQL `set_rider_availability()`):

1. Tap **Enable Ride Alerts** in the Rider Dashboard (or Rider Profile) to grant browser permission and save the device subscription.
2. Tap **Send Test Ride Alert** — the server dispatches a genuine Web Push notification containing a unique server-generated challenge. Sending the test alert **does not** auto-confirm setup.
3. Confirm receipt of the real notification by tapping it or pressing **I Received the Test Alert**. This records `riders.push_notifications_confirmed_at` server-side and unlocks Free mode.

Customers may optionally enable ride notifications from **Customer Profile → Ride Status Notifications**; skipping or using an unsupported browser never blocks booking, and Supabase Realtime + 10-second polling remain active fallbacks.

---

## 5. Screen Wake Lock & 3-Minute GPS Freshness

- **Screen Wake Lock:** Requested automatically ONLY when an approved rider is in **Free** mode on a visible Rider Portal tab, re-acquired on `visibilitychange`, and released immediately on Busy, Offline, sign-out, or tab exit.
- **Platform Limitation:** Screen Wake Lock works only on supported browsers while the page remains open and visible; it cannot keep a device awake when the screen is locked, the app is closed, or the OS suspends the tab.
- **GPS Policy:** Foreground GPS heartbeat remains **90 seconds** while Free and visible. Riders whose last GPS fix is older than **3 minutes** become ineligible for matching and are transitioned to Offline by server checks and maintenance.

---

## 6. Real-Device Manual Verification Checklist

Automated tests verify code paths, payload privacy, pruning logic, Wake Lock state transitions, and SQL guards, **not** physical device push delivery. Before declaring production readiness, verify on real hardware over HTTPS:

- [ ] **Android Chrome:** Install PWA from prompt, open from Home Screen, verify standalone chrome and offline `/offline` fallback in Airplane Mode.
- [ ] **iPhone Safari (16.4+):** Add to Home Screen, launch installed icon, confirm notification permission prompt works inside standalone PWA.
- [ ] **Rider End-to-End Test Alert:** Confirm switching to Free is blocked (`403`) before test confirmation; register device, send test alert, verify system notification appears while app is backgrounded/locked, confirm receipt, verify Free mode unlocks.
- [ ] **Background Ride Push:** With Rider app backgrounded/closed, submit a customer ride request → verify rider receives push alert with minimal safe text (no phone, no exact coordinates, no pickup note) and tapping opens `/rider`.
- [ ] **Negotiation & Trip Pushes:** Verify customer receives background push for rider counteroffer, fare agreement, rider en route, rider arrived, trip completed, and cancellation; verify rider receives push for customer counteroffer acceptance and cancellation.
- [ ] **Wake Lock:** Confirm screen stays awake while rider is Free on a visible Android Chrome tab and releases when switching to Busy or Offline.
- [ ] **3-Minute Stale GPS:** Pause rider foreground tab for >3 minutes and confirm server marks rider stale/ineligible and Offline.
- [ ] **1-Minute Scheduler:** Verify external cron hits `POST /api/cron/marketplace` every minute with `Authorization: Bearer <CRON_SECRET>` and returns `200 OK`.
