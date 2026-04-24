# Merge Handoff — Branch: `ui_modification` / `stupefied-shamir`

**Date:** 2026-04-24  
**PR scope:** Frontend only (`gcp-frontend/`). Backend changes are already committed to this branch but do **not** need to go into the teammate's PR — sort those out after merge.

---

## What Was Done (Summary)

### Auth / Login
- **`gcp-frontend/next.config.js`** — Fixed dev proxy: default backend origin was pointing to port `4001`, changed to `4000`. All `/api/*` calls go through Next.js rewrite → no CORS issues.
- **`gcp-frontend/src/lib/api/client.ts`** — Simplified `withBase()` to always return the path unchanged (relative URL). Removed the `IS_PROD` / `API_BASE` logic that was causing "failed to fetch" in dev.
- **`gcp-backend/src/controllers/auth.controller.ts`** — Added `BYPASS_AUTH` short-circuit to the `/api/auth/me` handler. When `BYPASS_AUTH=true`, it now returns a synthetic admin without hitting the DB (previously crashed because `userId=1` didn't exist in the DB).

### Rusty Taco — Daily Page
- **`gcp-backend/src/services/rusty/rusty.service.ts`** — Complete rewrite. The old service was querying `serving.fact_store_day` (an Athena/Snowflake table that does NOT exist in Neon Postgres). All queries were rewritten to use `plum_daily_store_sales`. Dollar values are stored as-is (not cents), so all `c2d()` conversions were removed.

### Dunn Brothers — Daily + Weekly Sales (Backend)
- **`gcp-backend/src/controllers/dunn.controller.ts`** — Added 9 new route handlers:
  - `getDunnKpis`, `getDunnDailyTrend`, `getDunnTimeHorizons`, `getDunnLeaderboard`, `getDunnSalesChannels`, `getDunnQuartiles`, `getDunnSegments` (daily)
  - `getDunnWeeklySummary`, `getDunnWeeklyStores` (weekly)
- **`gcp-backend/src/routes/dunn.routes.ts`** — Registered all 9 new routes.

### Store Profiles
- **`gcp-backend/src/scripts/migrate_store_profile_rates.ts`** — One-time migration script (already run against the DB). Added `royalty_rate` and `ad_fund_rate` columns to `store_site_profile`. The repo queries for these columns but the table didn't have them yet — it was crashing every load.

### Weekly Sales Dashboard
- **`gcp-frontend/src/features/weeklySales/`** — Wired to real backend (`/api/dunn/weekly-summary`, `/api/dunn/weekly-stores`). Removed placeholder data.
- **`gcp-frontend/src/features/momosDashboard/`** — Added 7D / 14D / 30D / 90D period selector. Backend filters by period window.

### Lambda Automation (new files, not deployed)
- `lambda/momos_scraper/handler.py` — AWS Lambda entry point for Momos scraper
- `lambda/catering_etl/handler.py` — AWS Lambda entry point for catering ETL
- `lambda/requirements.txt`, `lambda/README.md`

---

## Database Changes

> These were run directly against the Neon Postgres DB. No migration runner — just one-off scripts.

| Change | SQL | Status |
|--------|-----|--------|
| Added `royalty_rate numeric(8,5)` to `store_site_profile` | `ALTER TABLE public.store_site_profile ADD COLUMN IF NOT EXISTS royalty_rate numeric(8,5)` | ✅ Done |
| Added `ad_fund_rate numeric(8,5)` to `store_site_profile` | `ALTER TABLE public.store_site_profile ADD COLUMN IF NOT EXISTS ad_fund_rate numeric(8,5)` | ✅ Done |

**Key facts about table data:**
- `plum_daily_store_sales` (Rusty Taco source): data ends **2026-01-19**
- `daily_store_metrics` (Dunn Brothers source): data ends **2025-12-17**
- Neither table is being actively refreshed right now. Data is stale.

---

## Known Broken / Unfixed

### 🔴 Daily Sales Dashboard — ALL ZEROS
**This is the big one. Do NOT merge our `DailySalesDashboard.tsx` — use the teammate's version instead.**

Root cause: The dashboard defaults the "as of" date to **yesterday** (`2026-04-24`). Both data sources are months behind:
- Rusty Taco: last data `2026-01-19` (3 months stale)
- Dunn Brothers: last data `2025-12-17` (4+ months stale)

So every query runs against an empty date range and returns zeros. Workaround is to manually set the date picker to a date within the data range, but that's a terrible UX. The proper fix is a `/api/dunn/max-date` endpoint that the frontend fetches on load and snaps the date to — this was partially built and then backed out. The teammate's working daily sales should take precedence here.

### 🟡 Dunn Brothers Daily Sales — Stale Data
Even if the date picker is manually set correctly, `daily_store_metrics` only has data through 2025-12-17. The Dunn Brothers ETL / scraper is not running. Whoever owns data ingestion needs to backfill and set up a refresh job.

### 🟡 Catering Dashboard — Tables Empty
The catering backend endpoints exist but the tables (`catering_ezcater_orders`, `catering_olo_orders`, `catering_customers`) are empty. The ETL (`PlumPOS_data/catering_etl.py`) was never run against the DB. Run it if the Excel source files are available.

### 🟡 Momos Period Selector — Fuzzy Match
The period selector (7D/14D/30D/90D) filters by a fuzzy day-window match on the `momos_daily_ratings` table. If the Momos scraper hasn't run recently, changing the period may return no data.

### 🟡 Store Profiles — Read Works, Write Untested
`GET /api/store-profiles` now returns 35 stores after the migration. `PUT` (upsert) was not re-tested after the migration. It should work but verify before demoing.

### 🟡 Hourly Sales (Dunn Brothers)
The hourly sales query joins `hourly_store_metrics` and filters by store ID parsed from the store name string (e.g. `"123 Main St"` → `123`). This is brittle and will silently return no data if store names don't start with a number. Not newly broken — was like this before.

### 🟡 Annual Sales Dashboard
Listed in the registry but the feature module is a stub. No backend, no data.

---

## PR Instructions

**Only open a PR for `gcp-frontend/` changes.** The backend changes are committed to this branch but coordinate with the teammate before merging those — the backend may conflict with whatever they've done for daily sales.

Files changed on the frontend side (relative to `dev`):
- `gcp-frontend/next.config.js` — proxy port fix
- `gcp-frontend/src/lib/api/client.ts` — relative URL fix
- `gcp-frontend/src/features/weeklySales/**` — wired to real backend
- `gcp-frontend/src/features/momosDashboard/**` — period selector added
- `gcp-frontend/src/features/dailySales/**` — **USE TEAMMATE'S VERSION**

---

## Environment Notes

```
# Backend .env (Neon Postgres)
DATABASE_URL=postgresql://neondb_owner:...@ep-patient-haze-ad4bd8tz-pooler.c-2.us-east-1.aws.neon.tech/neondb?sslmode=require
PORT=4000
BYPASS_AUTH=true   # set false for real auth
JWT_SECRET=dev_secret_change_me
COOKIE_NAME=gcp_auth

# Frontend .env.local
NEXT_PUBLIC_BACKEND_ORIGIN=http://localhost:4000  # optional, proxy defaults to 4000
```
