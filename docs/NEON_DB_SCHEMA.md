# Neon Postgres schema (neondb)

This project uses a Neon-hosted Postgres database (`neondb`). Current public relations:

- `daily_store_metrics` (table)
- `hourly_store_metrics` (table)
- `users` (table)
- `users_id_seq` (sequence)

> Source: `psql` `\d` and `\d <table>` output captured in this repo.

---

## Table: `public.daily_store_metrics`

Daily, per-store KPI snapshot used for the Net Sales dashboard and other daily rollups.

**Primary key**: `(brand, store_name, day)`

### Columns

| Column | Type | Nullable | Default | Notes |
|---|---|---:|---|---|
| `brand` | `text` | no |  | Brand identifier (example in code: `dunn_brothers`). |
| `store_name` | `text` | no |  | Store identifier / name. |
| `day` | `date` | no |  | Calendar date for the metrics row. |
| `orders_count` | `integer` | no | `0` | Number of orders for the day. |
| `net_sales` | `numeric(14,2)` | no | `0` | Net sales for the day. |
| `taxes` | `numeric(14,2)` | no | `0` | Taxes for the day. |
| `discounts` | `numeric(14,2)` | no | `0` | Discounts for the day. |
| `gross_sales` | `numeric(14,2)` | no | `0` | Gross sales for the day. |
| `tips` | `numeric(14,2)` | no | `0` | Tips for the day. |
| `updated_at` | `timestamp with time zone` | no | `now()` | Row update timestamp. |

### Indexes

- `daily_store_metrics_pkey` PRIMARY KEY, btree `(brand, store_name, day)`
- `daily_store_metrics_day_idx` btree `(brand, day DESC)`
- `daily_store_metrics_store_day_idx` btree `(brand, store_name, day DESC)`

---

## Table: `public.hourly_store_metrics`

Hourly, per-store KPI snapshot used for the Hourly Sales dashboard.

**Primary key**: `(brand, store_name, hour)`

> Important: `hour` is a **timestamp with time zone**, not an integer. If you need an hour-of-day (0–23), compute it with `EXTRACT(HOUR FROM hour)`.

### Columns

| Column | Type | Nullable | Default | Notes |
|---|---|---:|---|---|
| `brand` | `text` | no |  | Brand identifier. |
| `store_name` | `text` | no |  | Store identifier / name. |
| `hour` | `timestamp with time zone` | no |  | Timestamp bucket (hourly). |
| `orders_count` | `integer` | no | `0` | Number of orders in that hour. |
| `items_sold_count` | `integer` | no | `0` | Items sold in that hour. |
| `net_sales` | `numeric(14,2)` | no | `0` | Net sales in that hour. |
| `taxes` | `numeric(14,2)` | no | `0` | Taxes in that hour. |
| `discounts` | `numeric(14,2)` | no | `0` | Discounts in that hour. |
| `gross_sales` | `numeric(14,2)` | no | `0` | Gross sales in that hour. |
| `tips` | `numeric(14,2)` | no | `0` | Tips in that hour. |
| `updated_at` | `timestamp with time zone` | no | `now()` | Row update timestamp. |

### Indexes

- `hourly_store_metrics_pkey` PRIMARY KEY, btree `(brand, store_name, hour)`
- `hourly_store_metrics_hour_idx` btree `(brand, hour DESC)`
- `hourly_store_metrics_store_hour_idx` btree `(brand, store_name, hour DESC)`

---

## Table: `public.users`

Application users for authentication/authorization.

**Primary key**: `id`

### Columns

| Column | Type | Nullable | Default | Notes |
|---|---|---:|---|---|
| `id` | `bigint` | no | `nextval('users_id_seq'::regclass)` | Surrogate user id. |
| `email` | `text` | no |  | User email (unique). |
| `password_hash` | `text` | no |  | Password hash (never store plaintext passwords). |
| `role` | `text` | no | `'admin'::text` | Role string (current default: `admin`). |
| `is_active` | `boolean` | no | `true` | Enable/disable account. |
| `created_at` | `timestamp with time zone` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamp with time zone` | no | `now()` | Update timestamp. |

### Indexes / constraints

- `users_pkey` PRIMARY KEY, btree `(id)`
- `users_email_idx` btree `(email)`
- `users_email_key` UNIQUE CONSTRAINT, btree `(email)`

---

## Sequence: `public.users_id_seq`

Sequence backing `users.id`.

---

## Notes / gotchas

- Hourly metrics use a `timestamptz` bucket column named `hour`. Avoid casting it to `int`.
- When querying hour ranges, it’s easiest to filter by timestamp boundaries:
  - `hour >= (start_date::date)::timestamptz`
  - `hour < ((end_date::date + 1)::timestamptz)`
