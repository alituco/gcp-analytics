# Rusty Taco Combined Checks (Bronze) — Backend Guide

This doc describes the **Rusty Taco combined checks table** we created in Athena/Glue and how backend services should query it.

---

## What this table is

`gcp_bronze.rusty_checks_combined_latest_normalized` is a **single “checks” fact table** that merges two sources:

1) **historical** (JSON files scraped per store, older data)
2) **plum_webhook** (Plum webhook ingestion, deduped via `plum_checks_latest`)

The merge rule is:
- **historical** covers: `2024-01-19` → `2025-09-22`
- **plum_webhook** covers: `2025-09-23` → `2026-02-18`

So you can query one table for the full timeline without double-counting overlap.

---

## Where it lives

**Athena table**
- `gcp_bronze.rusty_checks_combined_latest_normalized`

**S3 location**
- `s3://gcp-lake-dev/bronze/rusty_checks_combined_latest_normalized_v*/`  
  (versioned path; the Glue table points at the active version)

**Partitioned by**
- `yyyymm` (string like `2025-09`)

---

## Key columns you’ll use

### Identifiers
- `source_system`  
  One of:
  - `historical`
  - `plum_webhook`

- `restaurant`  
  Always `rusty_taco`

- `store_id` *(string, normalized)*  
  **4-digit, zero-padded** store/site id (e.g., `0536`, `3838`)  
  Use this for display and compatibility with other “store_id as string” tables.

- `store_id_num` *(bigint, normalized)*  
  Numeric version of store id.  
  **Use this for joins** to avoid `536` vs `0536` issues.

- `store_name` *(string)*  
  Derived for historical rows (from the source file naming).  
  For webhook rows it may be NULL unless you join to the store dim/view (below).

### Dates / timestamps
- `busi_date` *(date)*  
  Business date (what you should use for daily reporting).

- `check_ts` *(timestamp(3))*  
  Check timestamp (best-effort; from opened time).

- `yyyymm` *(string partition key)*  
  `YYYY-MM` derived from `busi_date`.  
  **Always filter by this** for fast/cheap queries.

### Sales metrics (all in cents)
All “*_cents” are integer cents:
- `net_sales_cents`
- `gross_sales_cents`
- `taxes_cents`
- `total_cents`

Optional/nullable fields (often NULL depending on source):
- `tips_cents`
- `discounts_cents`
- `service_charges_cents`

### Operational fields
- `order_type`
- `order_channel` (often NULL)
- `employee`
- `check_status`
- `guest_count`
- `items_sold_count`

### Lineage / debugging
- `check_id` *(string)*  
  Canonical check identifier:
