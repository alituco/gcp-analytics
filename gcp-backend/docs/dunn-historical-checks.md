# Dunn QU Checks: historical data architecture

This feature serves previously exported Dunn Brothers checks from PostgreSQL.
Interactive requests never query Athena or the source POS website.

## Data ownership

Migration `0037_dunn_historical_checks.sql` creates three Dunn-only tables:

- `public.dunn_historical_check_import_runs` records one checks or receipts
  source object, its SHA-256 hash, source version, target date range, manifest,
  inserted/updated/quarantined/failed row counts, and completion status.
- `public.dunn_historical_checks` contains searchable check headers.
- `public.dunn_historical_check_receipts` contains canonical parsed-item JSON
  when available and safe decoded fixed-width receipt text for checks present
  in the separate `items_raw` export.

Migration `0038_dunn_historical_store_roster.sql` adds the seven numbered QU
locations that are present in the archive but absent from the current roster.
They are inactive, non-comp stores owned by the inactive
`Dunn Brothers Historical / Unassigned` record. It also grants those stores,
plus existing inactive stores 208 and 248, only to the three configured
brand-wide groups. Ordinary franchisee accounts keep their existing
store-level scope. `Headquarters Lab` and `Huntsville Lab` are source test
locations, not stores; the importer quarantines them.

The source identity of a check is:

```text
brand_key + source_system + source_store_id + business_date + source_check_id
```

`id` is the immutable application identity used by the detail API. An importer
should upsert on the source identity, retain `first_import_run_id` and
`first_seen_at`, and advance `last_import_run_id` and `last_seen_at`. It must
resolve every source store to `public.stores.id`; unresolved stores should fail
or be quarantined outside these serving tables.

The three source identifiers stay separate: `source_check_id` comes from
`checkNumberSubreport.checkId`, `reference_number` comes from
`referenceNumber`, and `check_number` comes from `checkNumber`.
`referenceNumber` is not unique: 14 archive rows collide at
store/date/reference-number granularity. Neither display number may replace
the nested CheckId as the canonical identity or receipt join key.
The direct S3 checks archive contains 5,488,050 raw rows and 5,487,926 numbered
store rows after 124 lab rows are quarantined. The separate `items_raw` archive
contains 5,209,931 raw rows and 5,209,809 numbered-store receipts, leaving
278,117 numbered checks without a source receipt. A legacy 5,222,202-row
projection and a latest-record projection that deduplicates on reference
number are not acceptable import sources; both omit source checks.

The header schema mirrors fields that actually exist in the QU archive: one
`check_ts`, `terminal_name`, `order_type_name`, `order_channel_name`, and
`items_sold_count`. It intentionally has no invented opened/closed timestamps,
guest count, revenue center, or employee/server field. Employee names are not
persisted or exposed by this v1. `check_ts` is a source-local wall time with no
timezone or offset. It is stored as `timestamp without time zone` and the API
returns it without `Z`; consumers must not shift it through a browser timezone.

All source money is converted losslessly to signed integer cents at import:
`gross_sales_cents`, `discounts_cents`, `net_sales_cents`, `taxes_cents`,
`service_charges_cents`, `tips_cents`, `amount_due_cents`, and
`amount_paid_cents`. API responses convert cents to canonical two-decimal
dollar strings. The importer should validate the observed source identities
`gross_sales = net_sales + discounts` and `amount_paid = amount_due + tips`
and reject violations rather than silently changing values. Receipt totals are
a separate snapshot and can legitimately differ from the later check header;
those differences are preserved and counted separately for refund and
non-refund checks in import-run QA metadata.

Status text is preserved rather than forced into an application enum. The
archive includes values such as `Ready To Process`, and the viewer must be able
to find those records without reclassifying or dropping them.

Header and receipt source hashes are lowercase, 64-character SHA-256 values.
Hashes should be calculated over deterministic canonical source records, not
over database-generated timestamps.

## Receipt data

The `items_raw` source does not contain HTML or structured item JSON. Its
`raw.data` field is URL-form-encoded fixed-width receipt text. The importer
decodes it, removes sensitive/payment sections and unsafe control characters,
and stores the result as `receipt_text` with a paired
`text_sanitizer_version`. It records skipped lab rows as quarantined, not
failed.

The receipt export is a separate, incomplete source in some historical months.
Headers are still imported for every valid check, and the importer records an
explicit `checksWithoutReceipts` QA count in the source manifest. Those checks
return `receipt: null`; they are not dropped or shown with fabricated items.
Older receipts also omit `raw.checkTotal`. Parent identity, store, date, check
number, and reference number are still reconciled, while the unavailable total
is counted as `unverifiableReceiptTotals` instead of being treated as zero.

Structured QU check numbers are operational identifiers, not payment-card
values, and remain visible in receipt headers. The detail service also restores
that identifier for receipts imported by the earlier sanitizer version, which
incorrectly replaced 12–19 digit check numbers with `[REDACTED]`.

`receipt_payload` is reserved for canonical structured items only after a
reliable parser exists. Until then it remains an empty object and the API
returns an empty `items` list. Version 1 of a populated payload uses this shape:

```json
{
  "items": [
    {
      "lineId": "source-line-id",
      "name": "Latte",
      "quantity": "1",
      "unitPriceAmount": "5.25",
      "grossAmount": "5.25",
      "discountAmount": "0.00",
      "netAmount": "5.25",
      "category": "Beverage",
      "modifiers": [{ "name": "Oat milk", "amount": "0.75" }]
    }
  ]
}
```

Money and quantities remain decimal strings. Do not put customer names,
addresses, phone numbers, email addresses, loyalty identifiers, payment-card
data, authorization codes, or payment tokens in this payload.

Refunds remain source-faithful: `items_sold_count` and monetary amounts may be
negative. Importers must never clamp them to zero.

Canonical JSON and safe receipt text are each capped at 2 MiB so one malformed
receipt cannot create an unbounded detail response. The frontend renders text
in a `<pre>`-style view, never as HTML. Preflight rejects an oversized receipt
before any database write; quarantine counts are reserved for recognized lab
locations that are intentionally excluded from the serving data.

## Authorization

All three endpoints require:

1. An active authenticated user.
2. `analytics.read`.
3. Explicit `dunn_brothers` brand access.
4. At least one accessible Dunn store.

Every repository query includes the complete internal `stores.id` allow-list
from the request authorization context. A requested `storeId` outside that
allow-list receives `403`; an inaccessible detail ID appears as `404`.
Inactive historical stores remain eligible when they are present in the
account's configured store access.

## API

### Store metadata

```http
GET /api/dunn/historical-checks/stores
```

This endpoint is separate from the current-store directory. It returns only
authorized stores with at least one imported historical check, including
inactive/closed stores. Availability is calculated from those same authorized
checks, so the frontend can default to the archive instead of today's date.

```json
{
  "brandKey": "dunn_brothers",
  "stores": [
    {
      "storeId": "123",
      "storeKey": "42",
      "name": "Savage",
      "isActive": false
    }
  ],
  "availability": {
    "startDate": "2023-09-01",
    "endDate": "2025-12-17"
  }
}
```

If the authorized scope has no imported checks, `stores` is empty and both
availability values are `null`. Statuses are not computed here because a
distinct-status scan across the archive is unnecessary for initial page load.

### List

```http
GET /api/dunn/historical-checks
  ?startDate=2025-01-01
  &endDate=2025-01-31
  &storeId=123
  &checkId=source-check-id
  &status=closed
  &limit=50
  &cursor=opaque-value
```

`startDate` and `endDate` are required and inclusive. A request is limited to
366 calendar days. `limit` defaults to 50 and cannot exceed 100. `storeId`,
`checkId`, `status`, and `cursor` are optional. `checkId` exact-matches the
nested source CheckId, reference number, or check number. Store/name selection
uses the metadata endpoint. The API intentionally has no generic free-text
query, avoiding a generated search document and GIN index on 5.2 million rows.

Ordering is `business_date DESC, historical check id DESC`. The response's
opaque cursor contains that stable keyset; there is no offset pagination.

```json
{
  "brandKey": "dunn_brothers",
  "checks": [
    {
      "historicalCheckId": "9821",
      "checkId": "source-check-id",
      "referenceNumber": "reference-1042",
      "checkNumber": "1042",
      "storeId": "123",
      "storeKey": "42",
      "storeName": "Savage",
      "businessDate": "2025-01-12",
      "checkTimestamp": "2025-01-12T14:08:00.000",
      "status": "closed",
      "terminalName": "Counter 1",
      "orderTypeName": "walk-in",
      "orderChannelName": "In Store",
      "itemCount": 2,
      "grossSalesAmount": "10.50",
      "discountAmount": "0.00",
      "netSalesAmount": "10.50",
      "taxAmount": "0.82",
      "serviceChargeAmount": "0.00",
      "tipAmount": "2.00",
      "amountDue": "11.32",
      "amountPaid": "13.32"
    }
  ],
  "page": { "hasMore": false, "nextCursor": null }
}
```

### Summary

```http
GET /api/dunn/historical-checks/summary
  ?startDate=2025-01-01
  &endDate=2025-01-31
  &storeId=123
  &checkId=source-check-id
```

The summary uses the same required date range, optional store/check filters,
and complete server-side store authorization as the list. It deliberately has
no cursor or limit: `checkCount`, `itemCount`, and every monetary total cover
all matching checks, not only the current 50-row page. Signed source values are
summed as integer cents in PostgreSQL and returned as exact two-decimal strings.

### Detail

```http
GET /api/dunn/historical-checks/:historicalCheckId
```

The primary-key lookup is exact and store-scoped. It returns the same safe
header fields, `sourceSystem`, `sourceStoreId`, and either a receipt or `null`.
The receipt shape is `{ items, receiptText, sanitizerVersion }`. Source
payloads, hashes, manifests, import errors, employee, customer, and payment
fields are never returned.

## Staging import runbook

The source is downloaded directly from S3. Neither the downloader nor the
interactive application issues an Athena query.

```bash
cd gcp-backend

# Uses the authenticated AWS shared profile `dev`. Files and the manifest land
# under the gitignored scratch/dunn_historical_checks/raw directory.
npm run dunn:historical-checks:download --

# Hash, byte-count, line-count, schema, identity, financial-equation, receipt
# parent, and documented receipt-gap validation. This never connects to
# PostgreSQL.
npm run dunn:historical-checks:validate -- --all

# The command refuses to write unless APP_ENV=staging. loadEnvironment then
# reads only staging.env and disables schedulers before creating the pool.
npm run dunn:historical-checks:import:staging -- --all
```

For a pilot, replace `--all` with one or more `--month YYYY-MM` arguments. The
manifest records the S3 object key, ETag, version ID when available, byte and
line counts, download time, and SHA-256. Every import verifies the local file
against that manifest before parsing it.

Imports are restartable and source-idempotent. A completed run with the same
object key and SHA-256 is a no-op. A changed object creates a distinct run and
upserts on the canonical source identity. Import counters separate inserted,
updated, quarantined, and failed records. No raw customer, employee, or payment
data is copied to PostgreSQL.

After a load, verify at minimum:

- source and database check/receipt counts match independently after documented
  lab quarantine;
- there are no duplicate canonical identities or orphan receipts, and missing
  source receipts match the recorded `checksWithoutReceipts` count;
- signed aggregate money matches the source for every month;
- `gross_sales = net_sales + discounts` and
  `amount_paid = amount_due + tips` have no failures;
- receipt/header total exceptions match the run manifest and are investigated
  as source discrepancies rather than silently overwritten;
- all imported source store IDs resolve to explicit Dunn store rows;
- a second import of unchanged files is a no-op; and
- store-scoped API tests cover active and inactive locations.
