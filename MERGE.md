# Frontend PR — Backend Integration Reference

This document lists every API endpoint the frontend calls, the query params it sends, and the exact JSON shape it expects back. Use this to make sure your backend covers everything before merging.

All requests go through the Next.js rewrite proxy (`/api/*` → backend). Auth is via HttpOnly JWT cookie (`gcp_auth`). Most routes require `requireAuth` middleware.

---

## Auth

| Method | Path | Auth required |
|--------|------|---------------|
| POST | `/api/auth/login` | No |
| GET | `/api/auth/me` | Yes |
| POST | `/api/auth/logout` | No |
| GET | `/api/auth/brands` | Yes |

**`GET /api/auth/me`** — response shape the frontend depends on:
```json
{
  "user": {
    "id": 1,
    "email": "user@example.com",
    "role": "admin",
    "franchisee_id": null,
    "organization": null,
    "display_name": "Ali T",
    "accessibleBrands": ["rusty_taco", "dunn_brothers"],
    "capabilities": ["analytics.read", "rusty.plum.admin", "store_profiles.edit"]
  }
}
```

**`GET /api/auth/brands`** — response:
```json
{ "brands": ["rusty_taco", "dunn_brothers"] }
```

---

## Stores

**`GET /api/stores?brand=rusty_taco,dunn_brothers`**

Accepts a comma-separated list of brand keys. Returns stores the authed user has access to.

```json
{
  "stores": [
    {
      "id": 1,
      "store_key": "101",
      "brand_key": "rusty_taco",
      "display_name": "Rusty Taco - Hurst TX",
      "owner_franchisee_id": 3,
      "is_active": true,
      "comp": true
    }
  ]
}
```

---

## Store Site Profiles

**`GET /api/store-site-profiles?brand=rusty_taco`**

```json
{
  "brand": "rusty_taco",
  "canEdit": true,
  "profiles": [
    {
      "storeId": 1,
      "storeKey": "101",
      "brandKey": "rusty_taco",
      "displayName": "Rusty Taco - Hurst TX",
      "ownerFranchiseeId": 3,
      "isActive": true,
      "comp": true,
      "address": "123 Main St",
      "areaSqft": 1800,
      "realEstateType": "end-cap",
      "serviceBarModel": null,
      "parkingSpotsCount": 40,
      "parkingSpotsRaw": null,
      "hasPatio": false,
      "seatsInterior": 32,
      "seatsPatio": null,
      "notes": null,
      "tags": [],
      "royaltyRate": 0.05,
      "adFundRate": 0.02,
      "updatedAt": "2025-12-01T00:00:00Z"
    }
  ]
}
```

> ⚠️ DB note: `royalty_rate` and `ad_fund_rate` columns were added via migration — make sure your DB has them (`ALTER TABLE store_site_profile ADD COLUMN IF NOT EXISTS royalty_rate numeric(8,5), ADD COLUMN IF NOT EXISTS ad_fund_rate numeric(8,5)`).

**`PUT /api/store-site-profiles/:storeId`** — body:
```json
{
  "brandKey": "rusty_taco",
  "address": "123 Main St",
  "areaSqft": 1800,
  "realEstateType": "end-cap",
  "serviceBarModel": null,
  "parkingSpotsCount": 40,
  "parkingSpotsRaw": null,
  "hasPatio": false,
  "seatsInterior": 32,
  "seatsPatio": null,
  "notes": null,
  "tags": [],
  "royaltyRate": 0.05,
  "adFundRate": 0.02
}
```
Response: `{ "ok": true, "brand": "rusty_taco", "profile": { ...same shape as GET } }`

---

## Rusty Taco — Daily Sales

All accept `?asOf=YYYY-MM-DD&range=1D|1W|1M|3M&storeIds=1,2,3` (storeIds is comma-separated).

| Method | Path |
|--------|------|
| GET | `/api/rusty/kpis` |
| GET | `/api/rusty/daily-trend` |
| GET | `/api/rusty/time-horizons` |
| GET | `/api/rusty/leaderboard` |
| GET | `/api/rusty/sales-channels` |
| GET | `/api/rusty/quartiles` |
| GET | `/api/rusty/segments` |
| GET | `/api/rusty/stores` |

**`GET /api/rusty/kpis`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "range": "1W",
  "kpis": [
    { "label": "Net Sales", "value": 123456.78, "previousValue": 115000, "changePercent": 7.3, "format": "currency" },
    { "label": "Transactions", "value": 4200, "previousValue": 3900, "changePercent": 7.7, "format": "number" },
    { "label": "Avg Check", "value": 29.39, "previousValue": 29.49, "changePercent": -0.3, "format": "currency" }
  ]
}
```

**`GET /api/rusty/daily-trend`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "dailyTrend": [
    { "date": "2026-01-13", "sales": 18200.50, "traffic": 620 }
  ]
}
```

**`GET /api/rusty/time-horizons`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "timeHorizons": [
    { "horizon": "PTD", "sales": 95000, "trafficCount": 3200, "varianceToLY": 4.2, "varianceToIndustry": 0 },
    { "horizon": "QTD", "sales": 310000, "trafficCount": 10500, "varianceToLY": 2.1, "varianceToIndustry": 0 },
    { "horizon": "YTD", "sales": 310000, "trafficCount": 10500, "varianceToLY": 2.1, "varianceToIndustry": 0 }
  ]
}
```

**`GET /api/rusty/leaderboard`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "topPerformers": [
    { "storeId": "101", "storeName": "Hurst TX", "location": "Hurst TX", "compSalesPercent": 8.2, "sales": 24500, "customerServiceRating": 0, "rankChange": 0 }
  ],
  "bottomPerformers": [ ]
}
```

**`GET /api/rusty/sales-channels`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "salesChannels": [
    { "channel": "Dine In", "revCenterId": "DINE_IN", "value": 85000, "color": "#4f46e5" },
    { "channel": "To Go", "revCenterId": "TO_GO", "value": 32000, "color": "#7c3aed" }
  ]
}
```
> The frontend groups channels by `revCenterId` using `revCenters.ts`. The grouping map is in `src/features/dailySales/data/revCenterHierarchy.ts`. Any `revCenterId` values not in that map are filtered out silently.

**`GET /api/rusty/quartiles`** response:
```json
{
  "brand": "rusty_taco",
  "quartiles": [
    { "quartile": "Q1 (Top)", "auv": 28000, "delta": 6.1 },
    { "quartile": "Q2", "auv": 21000, "delta": 2.4 },
    { "quartile": "Q3", "auv": 16000, "delta": -1.2 },
    { "quartile": "Q4 (Bottom)", "auv": 11000, "delta": -4.5 }
  ]
}
```

**`GET /api/rusty/segments`** response:
```json
{
  "brand": "rusty_taco",
  "segments": [
    { "segment": "Dine In", "revCenterId": "DINE_IN", "sales": 85000, "traffic": 2900, "avgCheck": 29.31, "compSales": 5.2 }
  ]
}
```

**`GET /api/rusty/stores?asOf=YYYY-MM-DD`** response:
```json
{
  "brand": "rusty_taco",
  "stores": [
    { "storeId": "101", "storeIdNum": 101, "storeName": "101 Hurst TX" }
  ]
}
```

---

## Rusty Taco — Weekly Sales

> ⚠️ The weekly sales functions in `src/lib/api/dunn.ts` are mislabeled "Dunn" but they actually call `/api/rusty/*` routes. Make sure these exist on the **Rusty** router, not the Dunn router.

| Method | Path | Params |
|--------|------|--------|
| GET | `/api/rusty/weekly-summary` | `?weeks=12&asOf=YYYY-MM-DD` |
| GET | `/api/rusty/weekly-stores` | `?asOf=YYYY-MM-DD` |
| GET | `/api/rusty/weekly-channel-mix` | `?weeks=12&asOf=YYYY-MM-DD` |
| GET | `/api/rusty/store-weekly-history` | `?storeId=101&weeks=12&asOf=YYYY-MM-DD` |

**`GET /api/rusty/weekly-summary`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "weeks": 12,
  "weeklyData": [
    {
      "week": "2026-01-13",
      "weekLabel": "Jan 13",
      "sales": 135000,
      "grossSales": 141000,
      "tax": 6000,
      "traffic": 4600,
      "salesGrowthPercent": 3.2
    }
  ]
}
```

**`GET /api/rusty/weekly-stores`** response:
```json
{
  "brand": "rusty_taco",
  "weekStart": "2026-01-13",
  "weekEnd": "2026-01-19",
  "stores": [
    {
      "storeId": "101",
      "storeName": "Hurst TX",
      "type": "franchise",
      "franchisee_name": "John Smith",
      "region": "TX",
      "salesBand": "$25K-50K",
      "geography": "Suburban",
      "state": "TX",
      "city": "Hurst",
      "latitude": 32.85,
      "longitude": -97.17,
      "weeklySales": 28400,
      "salesChangePercent": 4.1,
      "weeklyTraffic": 960,
      "trafficChangePercent": 2.3,
      "isComp": true,
      "tags": [],
      "weeklyHistory": []
    }
  ]
}
```

**`GET /api/rusty/weekly-channel-mix`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "weeks": 12,
  "start": "2025-10-27",
  "channels": [
    { "revCenterId": "DINE_IN", "netSales": 780000, "checkCount": 26000, "pct": 62.5 }
  ]
}
```

**`GET /api/rusty/store-weekly-history?storeId=101&weeks=12`** response:
```json
{
  "brand": "rusty_taco",
  "asOf": "2026-01-19",
  "weeks": 12,
  "store": { "...same shape as weekly-stores store object, with weeklyHistory populated": true }
}
```
`weeklyHistory` is an array of `{ week, weekLabel, sales, grossSales, tax, traffic, salesGrowthPercent }`.

---

## Dunn Brothers — Daily Sales

All accept `?asOf=YYYY-MM-DD&range=1D|1W|1M|3M&storeIds=1,2,3`.

| Method | Path |
|--------|------|
| GET | `/api/dunn/kpis` |
| GET | `/api/dunn/daily-trend` |
| GET | `/api/dunn/time-horizons` |
| GET | `/api/dunn/leaderboard` |
| GET | `/api/dunn/sales-channels` |
| GET | `/api/dunn/quartiles` |
| GET | `/api/dunn/segments` |

Response shapes are identical to the Rusty Taco equivalents above, just with `"brand": "dunn_brothers"`. Dunn Brothers has no rev-center breakdown — `sales-channels` returns a single `{ channel: "Net Sales", revCenterId: "NET_SALES", value: X }` entry.

---

## Rusty Taco — Momos Ops Scorecard

**`GET /api/rusty/momos/scorecard?period=30d`**

`period` is optional. Accepted values: `7d`, `14d`, `30d`, `90d`. Defaults to most recent period.

```json
{
  "stores": [
    {
      "outlet_id": "abc123",
      "store_number": 101,
      "outlet_name": "101 - Hurst, TX",
      "momos_score_rank": 3,
      "momos_score": 87.4,
      "momos_score_max": 100,
      "total_reviews": 245,
      "avg_rating": 4.3,
      "csat": 0.82,
      "reply_rate": 0.91,
      "resolution_rate": 0.76,
      "reviews_online_rep": 180,
      "avg_rating_online_rep": 4.4,
      "csat_online_rep": 0.85,
      "reviews_3pd": 65,
      "avg_rating_3pd": 4.1,
      "csat_3pd": 0.74,
      "reviews_surveys": null,
      "avg_rating_surveys": null,
      "csat_surveys": null,
      "stars_5": 140, "stars_4": 60, "stars_3": 28, "stars_2": 12, "stars_1": 5,
      "boosted_reviews": 0,
      "lifetime_reviews": 890,
      "lifetime_avg_rating": 4.2,
      "resolution_rate_online_rep": 0.79,
      "resolution_rate_3pd": 0.68,
      "resolution_rate_surveys": null,
      "nps": 42,
      "period_start": "2025-12-01",
      "period_end": "2025-12-31"
    }
  ],
  "summary": {
    "period_start": "2025-12-01",
    "period_end": "2025-12-31",
    "store_count": 30,
    "avg_momos_score": 81.2,
    "avg_rating": 4.2,
    "total_reviews": 6840,
    "avg_reply_rate": 0.88,
    "avg_resolution_rate": 0.72,
    "avg_csat": 0.80,
    "avg_nps": 38
  },
  "trend": [
    { "period_end": "2025-12-31", "avg_rating": 4.2, "total_reviews": 6840, "avg_csat": 0.80 }
  ]
}
```

---

## Rusty Taco — Catering

> ⚠️ Tables (`catering_ezcater_orders`, `catering_olo_orders`, `catering_customers`) are empty in the DB — ETL was never run. Wire up the endpoints but they'll return empty arrays until data is loaded.

`timeRange` param values: `"30d"`, `"90d"`, `"180d"`, `"all"`. `customerType`: `"all"`, `"corporate"`, `"individual"`.

| Method | Path | Params |
|--------|------|--------|
| GET | `/api/rusty/catering/kpis` | `?timeRange=30d` |
| GET | `/api/rusty/catering/customers` | `?timeRange=30d&customerType=all` |
| GET | `/api/rusty/catering/fees` | — |
| GET | `/api/rusty/catering/flow` | — |
| GET | `/api/rusty/catering/validation` | — |
| GET | `/api/rusty/catering/geocoded` | — |

**`GET /api/rusty/catering/kpis`** response:
```json
{
  "kpis": {
    "total_revenue": 84200,
    "total_orders": 312,
    "avg_order_value": 269.87,
    "unique_customers": 198,
    "repeat_customers": 87,
    "repeat_rate": 0.44,
    "high_churn_count": 23
  }
}
```

**`GET /api/rusty/catering/customers`** response:
```json
{
  "customers": [
    {
      "id": 1,
      "customer_email": "corp@company.com",
      "customer_phone": null,
      "customer_name": "Acme Corp",
      "is_ezcater_masked": false,
      "first_order_date": "2025-06-15",
      "last_order_date": "2025-12-20",
      "total_orders": 8,
      "total_revenue": 2480.50,
      "avg_order_value": 310.06,
      "days_since_last_order": 30,
      "order_frequency_days": 28,
      "delivery_address": "500 Corporate Blvd, Dallas TX",
      "customer_type": "corporate",
      "churn_score": 0.3,
      "category": "loyal",
      "tags": ["corporate", "repeat"]
    }
  ]
}
```

**`GET /api/rusty/catering/fees`** response:
```json
{
  "fees": [
    { "fee_type": "Commission", "total_amount": 12400, "pct_of_food": 0.148, "order_count": 250, "avg_per_order": 49.60 }
  ]
}
```

**`GET /api/rusty/catering/flow`** response:
```json
{
  "flow": {
    "ezcater_food_total": 84200,
    "ezcater_commission": 12400,
    "ezcater_delivery_fee": 3800,
    "ezcater_payment_txn_fee": 1200,
    "ezcater_misc_fees": 400,
    "ezcater_rewards": 600,
    "ezcater_marketplace_fees_tax": 320,
    "ezcater_caterer_total_due": 65480,
    "olo_subtotal": 18600,
    "olo_tax": 1550,
    "olo_tip": 920,
    "olo_delivery_fee": 740,
    "olo_total": 21810,
    "ezcater_order_count": 250,
    "olo_order_count": 62,
    "matched_order_count": 58
  }
}
```

**`GET /api/rusty/catering/validation`** response:
```json
{
  "validation": [
    {
      "store_number": "101",
      "store_name": "Hurst TX",
      "ezcater_orders": 42,
      "olo_matched": 39,
      "olo_unmatched": 3,
      "match_rate": 0.929,
      "total_food_revenue": 11200,
      "total_caterer_due": 8900
    }
  ]
}
```

**`GET /api/rusty/catering/geocoded`** response:
```json
{
  "deliveries": [
    { "id": 1, "name": "Acme Corp", "address": "500 Corporate Blvd, Dallas TX", "lat": 32.78, "lng": -96.80, "totalOrders": 8, "totalRevenue": 2480.50 }
  ]
}
```

---

## Rusty Taco — OLO

> 🔴 These endpoints do not exist yet — the OLO dashboard page is wired but will show errors until these are implemented.

| Method | Path | Params |
|--------|------|--------|
| GET | `/api/rusty/olo/kpis` | `?days=30&store=ALL&asOf=YYYY-MM-DD` |
| GET | `/api/rusty/olo/daily-trend` | `?days=30&store=ALL&asOf=YYYY-MM-DD` |
| GET | `/api/rusty/olo/channel-mix` | `?days=30&store=ALL&asOf=YYYY-MM-DD` |
| GET | `/api/rusty/olo/stores` | `?days=30&asOf=YYYY-MM-DD` |

**`GET /api/rusty/olo/kpis`** response:
```json
{
  "totalOrders": 1840,
  "totalRevenue": 52400,
  "avgOrderValue": 28.48,
  "deliveryPct": 0.62,
  "thirdPartyPct": 0.28,
  "optInPct": 0.74
}
```

**`GET /api/rusty/olo/daily-trend`** response (array, no wrapper):
```json
[
  { "date": "2026-01-13", "orders": 68, "revenue": 1940, "deliveryOrders": 42, "pickupOrders": 26 }
]
```

**`GET /api/rusty/olo/channel-mix`** response (array):
```json
[
  { "channel": "Delivery", "orders": 1140, "revenue": 32400, "pct": 0.62 },
  { "channel": "Pickup", "orders": 700, "revenue": 20000, "pct": 0.38 }
]
```

**`GET /api/rusty/olo/stores`** response (array):
```json
[
  { "storeKey": "101", "storeName": "Hurst TX", "orders": 240, "revenue": 6800, "avgOrderValue": 28.33, "deliveryPct": 0.65 }
]
```

---

## PDF / Report Endpoints (Next.js API routes)

These live in `gcp-frontend/pages/api/rusty/plum/` and run server-side inside Next.js — they are **not** Express backend routes. They call your Plum scraper service directly. No work needed on the Express backend for these.

| Method | Next.js route | Purpose |
|--------|---------------|---------|
| POST | `/api/rusty/plum/daily-sales-report` | Trigger Plum cookie refresh |
| POST | `/api/rusty/plum/daily-flash-report` | Run Plum daily flash scrape |
| POST | `/api/rusty/plum/daily-flash-pdf` | Generate hybrid PDF |
| GET | `/api/rusty/plum/runs` | List ingestion run history |
| GET | `/api/rusty/plum/settings` | Get ingestion settings |
| POST | `/api/rusty/plum/manual-ingestion` | Trigger manual ingestion |
| POST | `/api/rusty/plum/manual-send` | Send report email manually |

For `GET /api/reports/daily-flash?asOf=&storeIds=` (the PDF download button on the daily sales page) — this **is** an Express route and should return a PDF blob with `Content-Type: application/pdf`.

---

## Database Changes Already Applied to Neon

```sql
-- Run before merging if your DB doesn't have these yet
ALTER TABLE public.store_site_profile
  ADD COLUMN IF NOT EXISTS royalty_rate  numeric(8,5),
  ADD COLUMN IF NOT EXISTS ad_fund_rate  numeric(8,5);
```

Everything else (tables, indexes) should be in sync with the existing schema.

---

## Known Issues to Resolve After Merge

- **Daily sales zeros** — `DailySalesDashboard.tsx` defaults to yesterday, but Rusty data ends `2026-01-19` and Dunn data ends `2025-12-17`. Use the teammate's working version of this file; do not take ours.
- **Weekly routes mislabeled** — `fetchDunnWeeklySummary` / `fetchDunnWeeklyStores` in `dunn.ts` actually call `/api/rusty/weekly-*` routes. Make sure those routes exist on the Rusty router.
- **OLO dashboard** — shows errors until `/api/rusty/olo/*` endpoints are implemented.
- **Catering dashboard** — endpoints exist but tables are empty until the catering ETL is run.
