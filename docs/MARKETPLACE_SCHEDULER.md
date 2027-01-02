# GBEMIDEBE — Marketplace Maintenance Scheduler Operations Guide

## Overview

GBEMIDEBE enforces server-clock expiry, staged matching radius expansion, and durable Web Push outbox retries via two server-side primitives:

1. **PostgreSQL RPC `public.process_marketplace_maintenance()`** (`service_role` only):
   - Marks Free riders whose server `free_expires_at` has elapsed, whose operational verification is no longer valid, or whose confirmed push notification setup has been removed `offline`.
   - Marks Free riders whose foreground GPS exceeds `app_config.rider_location_stale_minutes` (default **`3` minutes**, paired with the preserved **90-second** foreground GPS heartbeat) or falls outside active `public.zones.boundary_geojson` polygons `offline`.
   - Expires overdue `pending` offers and unmatched `open`/`negotiating` ride requests + notifications, writing immutable audit records into `public.events`.
2. **HTTP Endpoint `GET|POST /api/cron/marketplace`**:
   - Protected by `Authorization: Bearer <CRON_SECRET>` using timing-safe comparison (`crypto.timingSafeEqual`).
   - Invokes `public.process_marketplace_maintenance()`, enqueues privacy-safe expiry push notifications, advances matching stages (`1.0 km -> 1.5 km -> 2.0 km` per `public.app_config`) using atomic one-batch-per-stage PostgreSQL dispatch locks (`public.claim_matching_stage_dispatch`), and drains due/retryable rows from `public.push_notification_outbox`.

**Important:** Even if the scheduler is delayed, PostgreSQL acceptance and availability RPCs (`rider_accept_ride_request`, `submit_rider_counteroffer`, `accept_ride_offer`, `set_rider_availability`, `get_my_rider_availability`) independently revalidate expiry, 3-minute GPS freshness, confirmed push setup, and active zone membership at transaction time. However, a **1-minute scheduler** is still required in production so unmatched requests advance stages (`0s -> 60s -> 120s`), expire cleanly at `180s`, mark stale Free riders Offline promptly, and retry transient Web Push failures even when no browser tab is open.

---

## Current Repository Status

- **No 1-minute scheduler is currently active in this repository.** `vercel.json` intentionally omits a `* * * * *` cron block because Vercel Hobby rejects per-minute schedules during deployment.
- **Required Production Action:** Configure one of the 1-minute scheduling options below against your deployed production URL and verify it returns `200 OK`.

---

## Required Environment Variables (Vercel / Host)

Configure the following server-only variables in your deployment environment (never expose private secrets as `NEXT_PUBLIC_*` and never commit actual values to Git):

| Variable | Scope | Purpose |
| --- | --- | --- |
| `CRON_SECRET` | Server-only | High-entropy shared secret (at least 32 random bytes, e.g. `openssl rand -hex 32`) required in `Authorization: Bearer <CRON_SECRET>` for `/api/cron/marketplace`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Used strictly inside server-side marketplace dispatch, maintenance, and push delivery (`src/lib/supabase/admin.ts`). |
| `NEXT_PUBLIC_SUPABASE_URL` | Public / Server | Supabase project URL. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Public / Server | Web Push VAPID public key used for browser `PushManager.subscribe()`. |
| `VAPID_PRIVATE_KEY` | Server-only | Web Push VAPID private key used to sign outgoing background pushes. |
| `VAPID_SUBJECT` | Server-only | Contact URI for push providers (`mailto:ops@yourdomain.com` or `https://yourdomain.com`). |

---

## Scheduling Options (1-Minute Cadence)

### Option A — Vercel Pro Plan Cron (Native)

If deploying on **Vercel Pro**, add the following to `vercel.json` in your production deployment:

```json
{
  "crons": [
    {
      "path": "/api/cron/marketplace",
      "schedule": "* * * * *"
    }
  ]
}
```

Vercel automatically sends `Authorization: Bearer ${CRON_SECRET}` when `CRON_SECRET` is configured in the Vercel project environment variables.

### Option B — External Free Scheduler (Vercel Hobby Compatible)

Use any reliable HTTPS cron service (e.g., cron-job.org, Cloudflare Workers Cron Trigger, or Better Stack heartbeat) configured on a **1-minute interval**:

- **Method:** `POST` (or `GET`)
- **URL:** `https://<your-gbemidebe-domain>/api/cron/marketplace`
- **Header:** `Authorization: Bearer <CRON_SECRET>`
- **Timeout:** `15 seconds`

### Option C — Supabase `pg_cron` + `pg_net` (Optional In-Database Schedule)

If `pg_cron` and `pg_net` are enabled on your Supabase project, schedule a 1-minute HTTP `POST` to `/api/cron/marketplace` with `Authorization: Bearer <CRON_SECRET>` so maintenance, staged matching expansion, and push outbox retries all execute together.

---

## Verification Check

Test against your staging deployment (never paste real secrets into logs or chat):

```bash
curl -i -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://<your-staging-domain>/api/cron/marketplace
```

Expected response:
- **Without / invalid secret:** `401 Unauthorized`
- **With valid `CRON_SECRET`:** `200 OK` JSON summary containing `expiredFreeRiders`, `expiredStaleRiders`, `expiredOffers`, `expiredRequests`, `expandedRequests`, `newNotificationsSent`, `pushOutbox`, and `ranAt`.
