# Dunn Brothers Canonical Checks v1

This pipeline creates an additive, source-auditable Dunn Brothers check layer
from January 1, 2025 forward. It does not replace or modify the existing
`gcp_bronze.dunn_checks_combined_latest` compatibility view, and no application
consumer is switched by the bootstrap.

## Source ownership

Selection happens once per store and business date. Missing data is reported;
the pipeline does not silently fall back to a lower-priority source or create
synthetic checks.

| Business-date window                        | Authoritative dataset  | Reason                                                    |
| ------------------------------------------- | ---------------------- | --------------------------------------------------------- |
| Before each store's registered Plum handoff | `qu_legacy`            | QU is the authoritative historical POS source.            |
| Handoff through 2026-01-18                  | `plum_historical_tlog` | Direct Plum TLOG archive covers the staggered transition. |
| 2026-01-19 onward                           | `anyconnector_webhook` | AnyConnector is the current Plum check feed.              |

The per-store handoff date comes from
`public.dunn_store_source_transitions`. The daily validation reference comes
from `public.dunn_daily_store_sales`, joined to the shared store registry so
Athena receives the business store ID rather than Neon's internal ID.

## Lake objects

### Raw

- `gcp_raw.dunn_plum_transition_tlog_raw_v1`
- `gcp_raw.dunn_check_daily_control_v1`

The immutable transition archive is stored under:

```text
s3://gcp-lake-dev/raw/historical_data/dunn_brothers/
  plum_transition_checks/archive/
```

The gzip CSV control snapshot is stored under:

```text
s3://gcp-lake-dev/raw/historical_data/dunn_brothers/
  plum_transition_checks/control/v1/daily/
```

### Bronze

- `dunn_checks_plum_historical_canonical_v1`: physical, deduplicated Iceberg
  checks from the direct transition scrape
- `dunn_check_daily_control_typed_v1`: typed daily control view
- `dunn_checks_qu_source_v1`: QU source adapter
- `dunn_checks_plum_historical_source_v1`: transition archive adapter
- `dunn_checks_webhook_source_v1`: AnyConnector adapter
- `dunn_checks_all_sources_v1`: union of the three source contracts

All source adapters expose the same check schema and retain the source key,
record key, ingestion timestamp, and raw JSON. Store aliases such as `New159`
and Plum site `1601` are normalized before webhook deduplication.

The webhook adapter excludes only the validated gift-card item names
`GiftCardActivate`, `GiftCardAddValue`, and `BulkGiftCard` from the reporting
sales measure. The direct historical adapter excludes its issuance and reload
fields, capped at each check's nonnegative net sales. Raw check sales and both
gift fields remain available for lineage. On transition days with exact check
coverage, this reduced the aggregate variance from $154,161.33 to $471.28.

### Silver

- `gcp_silver.dunn_check_source_day_quality_v1`
- `gcp_silver.dunn_checks_canonical_v1`
- `gcp_silver.dunn_checks_quarantine_v1`
- `gcp_silver.dunn_check_validation_store_day_v1`

These are physical, ZSTD-compressed Iceberg tables partitioned by business
month. Canonical contains checks only from the required source for each
store-day. Quarantine retains rows from overlapping or non-authoritative source
windows. Validation retains one required-source result per control store-day,
including explicit `missing`, `healthy`, `review_required`, and
`no_data_expected` states.

Sales are healthy within the greater of $1.00 or 0.1% of the control value.
Transactions are healthy within one check. The original and reporting sales
measures are both retained.

## Bootstrap commands

From `gcp-backend`, export the current T-1 Neon control snapshot:

```bash
npm run dunn:export-check-control
```

From the repository root, create each additive layer:

```bash
.venv/bin/python plum_scraping/scripts/build_dunn_checks_lake_v1.py --phase raw
.venv/bin/python plum_scraping/scripts/build_dunn_checks_lake_v1.py --phase bronze
.venv/bin/python plum_scraping/scripts/build_dunn_checks_lake_v1.py --phase sources
.venv/bin/python plum_scraping/scripts/build_dunn_checks_lake_v1.py --phase silver
```

The bootstrap phases refuse to overwrite an existing target or nonempty target
prefix. `update-sources` replaces only the five named v1 adapter views.
`rebuild-silver` first verifies all four v1 Iceberg table locations before it
replaces them. Every phase fingerprints the five pre-existing legacy/current
Dunn and Plum Glue objects before and after execution and fails if any
fingerprint changes.

## Current operating boundary

The v1 Silver tables are an audited bootstrap snapshot. The Bronze source views
remain current as webhook data arrives, but no daily Silver refresh scheduler or
application consumer switch is part of this change. A refresh process should be
added only after the remaining transition and webhook missing-day findings are
reviewed and the target reporting contract is approved.

## Bootstrap QA on 2026-08-14

All five protected pre-existing Glue objects had identical fingerprints before
and after every build phase. The source and canonical tables contained zero
duplicate `source_record_key` values.

| Canonical dataset      |    Checks | Store-days | Stores | Date range               |
| ---------------------- | --------: | ---------: | -----: | ------------------------ |
| `qu_legacy`            | 1,988,426 |     13,456 |     46 | 2025-01-01 to 2025-12-17 |
| `plum_historical_tlog` |   462,725 |      2,957 |     43 | 2025-05-23 to 2026-01-18 |
| `anyconnector_webhook` | 1,236,209 |      8,528 |     43 | 2026-01-19 to 2026-08-13 |

Required-source validation produced:

| Status           | Store-days | Expected transactions | Actual transactions | Expected sales |   Actual sales |
| ---------------- | ---------: | --------------------: | ------------------: | -------------: | -------------: |
| Healthy          |     23,955 |             3,506,003 |           3,506,010 | $34,885,105.88 | $34,885,054.29 |
| Missing          |        251 |                35,048 |                   0 |    $354,320.75 |          $0.00 |
| Review required  |        986 |               187,496 |             181,248 |  $1,870,422.36 |  $1,828,864.91 |
| No data expected |        126 |                     0 |                   0 |          $0.00 |          $0.00 |

QU matched the daily control exactly on all 13,456 populated authoritative
store-days. Of the missing days, 82 belong to the direct historical transition
window ($128,736.43 and 12,130 transactions) and 169 belong to the webhook
window ($225,584.32 and 22,918 transactions). Those gaps remain explicit for a
later targeted scrape or sender backfill.

The 33 lingering QU checks from 23 post-handoff store-days are retained in
quarantine and do not enter canonical totals.
