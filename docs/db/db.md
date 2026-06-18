# GCP Analytics — Website (Frontend + Backend)

> Database notes in this file may lag behind Neon. For source-sensitive work,
> query Neon directly or use `docs/DATA_SOURCES.md` as the curated guide.

This repo powers a **multi-tenant restaurant analytics website**. It supports:
- **Multiple brands** (e.g., `rusty_taco`, `dunn_brothers`)
- **Multiple franchisees** (each can own stores and/or be granted access to other stores)
- **Role-based access** (admin / exec-style users can see everything; franchise users see only allowed stores)

The core idea: **all analytics queries are scoped by brand + store access** so a user only sees what they’re allowed to see.

---

## Architecture (high level)

**Frontend (Next.js)**
- UI for login + dashboards
- Calls backend endpoints like `/api/auth/*` and `/api/{brand}/*`
- Uses cookies (`credentials: "include"`) so auth stays server-side (JWT/cookie session)

**Backend (Node/Express + Postgres)**
- Handles authentication + authorization (store scoping)
- Serves dashboard APIs (e.g., “daily net sales”, “YoY comparisons”)
- Reads analytics data from Postgres tables (`daily_store_metrics`, `hourly_store_metrics`)
- Enforces access via DB lookups:
  - user → franchisee → allowed stores

**Postgres (Neon)**
- Stores users, franchisees, store definitions, and access grants
- Stores time-series metrics

---

## Database schema overview

### `brands`
Represents restaurant brands supported by the platform.

**Columns**
- `brand_key` (PK): stable identifier (e.g., `rusty_taco`)
- `display_name`: UI name (e.g., “Rusty Taco”)
- `is_active`, `created_at`, `updated_at`

**Why it exists**
- We want multi-brand support without duplicating the rest of the schema.

---

### `franchisees`
Represents a franchise organization (an owner entity).

**Columns**
- `id` (PK)
- `name` (unique)
- `is_active`, timestamps

**Notes**
- Franchisees can own stores (via `stores.owner_franchisee_id`)
- Franchisees can also be granted access to additional stores (via `franchisee_store_access`)

---

### `stores`
Represents a physical store / location.

**Columns**
- `id` (PK)
- `brand_key` (FK → `brands.brand_key`)
- `store_key`: store identifier from source systems (e.g., `site_id` from POS)
- `display_name`: friendly label shown in UI
- `owner_franchisee_id` (FK → `franchisees.id`)
- `is_active`, timestamps

**Important constraints**
- `UNIQUE (brand_key, store_key)` prevents collisions across brands
- A store always belongs to exactly one brand

---

### `users`
Application users that can log in.

**Columns**
- `id` (PK)
- `email` (unique)
- `password_hash` (bcrypt)
- `role` (default `admin`)
- `franchisee_id` (nullable FK → `franchisees.id`)
- `is_active`, timestamps

**How it’s used**
- `role` determines if the user is “global” (admin/exec) vs scoped
- `franchisee_id` links the user to a franchisee for default store scoping

> If a user has no `franchisee_id`, they must be treated as “global/admin only” or blocked, depending on policy.

---

### `franchisee_store_access`
The access-control “join table” between franchisees and stores.

**Columns**
- `franchisee_id` (FK → `franchisees.id`)
- `store_id` (FK → `stores.id`)
- `access_role` (default `viewer`)
- `created_by_user_id` (nullable FK → `users.id`)
- `created_at`, `expires_at` (optional expiry support)

**Primary key**
- `(franchisee_id, store_id)` — one record per access grant

**Why this table matters**
- It allows **future flexibility**:
  - A franchisee can see stores they don’t own
  - Temporary access via `expires_at`
  - Different access roles per store (viewer/editor/admin)

---

### `daily_store_metrics` / `hourly_store_metrics`
Time-series metrics used by dashboards.

**Typical usage**
- Dashboard endpoints query these tables filtered by:
  - `brand_key`
  - `store_key` or `store_id` (depending on how your pipeline writes metrics)
  - date range

> Exact columns vary by pipeline, but conceptually this is your analytics fact data.

---

## Authorization model (how scoping works)

When a user requests analytics data:

1. **Authenticate** (cookie/session)
2. Load `users` row:
   - if `role` is admin/exec → allow across all brands/stores (or restrict by policy)
   - else require `franchisee_id`
3. Determine **allowed stores**:
   - Owned stores: `stores.owner_franchisee_id = users.franchisee_id`
   - Granted stores: join through `franchisee_store_access` (and `expires_at` if used)
4. All dashboard queries include an `IN (...)` filter for allowed stores (or a join)

This keeps the security model simple and scalable.

---

## Multi-brand UX (brand selection)

We support multiple brands. UX typically goes:

- User logs in
- UI shows **brand choices** that the user has access to (derived from allowed stores’ `brand_key`)
- After brand selection, dashboards only query that brand’s endpoints/data

This supports the case:
- a franchisee owns stores from **two different brands**

---

## Common queries (reference)

### Find the brands a user can access
```sql
select distinct s.brand_key
from users u
join stores s on s.owner_franchisee_id = u.franchisee_id
where u.email = 'someone@example.com'
union
select distinct s.brand_key
from users u
join franchisee_store_access fsa on fsa.franchisee_id = u.franchisee_id
join stores s on s.id = fsa.store_id
where u.email = 'someone@example.com'
  and (fsa.expires_at is null or fsa.expires_at > now());
```

### List stores a franchisee can access (owned + granted)
```sql
select s.*
from stores s
where s.owner_franchisee_id = $1

union

select s.*
from franchisee_store_access fsa
join stores s on s.id = fsa.store_id
where fsa.franchisee_id = $1
  and (fsa.expires_at is null or fsa.expires_at > now());
```

---

## Developer notes

- **Frontend must call backend with cookies enabled**:
  - `fetch(url, { credentials: "include" })`
- **Backend must set CORS correctly** to allow frontend origin and cookies:
  - `Access-Control-Allow-Credentials: true`
  - `Access-Control-Allow-Origin` must be the exact origin (not `*`)

---

## Next SaaS Step (Deferred)

Current policy is intentionally lightweight and env-driven:
- admin roles via `AUTH_ADMIN_ROLES`
- GCP edit eligibility via `AUTH_GCP_EDIT_FRANCHISEE_IDS`

When onboarding multiple parent companies (multiple GCP-like entities), migrate to
table-backed organization policy:
- add `organizations`
- add organization membership/link tables
- map franchisees to organizations

Keep current controller/service authorization contracts stable so this migration
can replace env allowlists without changing endpoint behavior.

---

