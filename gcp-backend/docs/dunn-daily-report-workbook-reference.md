# Dunn daily-report workbook reference

The Dunn daily sales report continues to read only from
`public.dunn_daily_store_sales`. An imported daily-report workbook is an audited
reference used while that serving table is rebuilt; report queries do not read
Excel files or branch between sources.

## Storage and selection

Migration `0041_dunn_daily_report_workbook_reference.sql` adds:

- one versioned batch record per source workbook, including the source SHA-256,
  comparison window, row counts, and a normalized manifest;
- raw reference rows at the original worksheet-row grain, including duplicates
  and unmapped locations; and
- workbook-batch lineage on each reconciled serving row.

Only the active batch and its exact 52-week comparison window are eligible.
Net sales and transactions are resolved independently for an existing Dunn
store-day:

1. use a valid direct Plum/Altametrics value when it exactly matches the
   workbook;
2. otherwise keep an existing audited override when it matches;
3. otherwise keep the check-source value when it matches; or
4. otherwise use the workbook value and label that metric
   `workbook_reference`.

Without a matching workbook row, existing routing is unchanged. Gross sales and
tax also keep their existing routing because the workbook does not validate
those fields. A workbook row does not invent a new store-day when neither Plum
nor the check source contains one.

## Import workflow

Apply migration `0041` before running the importer. Validate the workbook and
store mapping first:

```bash
npm run dunn:daily-report-workbook:validate -- \
  "/path/to/DBC - Daily Sales Report 09-15-2026.xlsx"
```

Import into staging:

```bash
npm run dunn:daily-report-workbook:import:staging -- \
  "/path/to/DBC - Daily Sales Report 09-15-2026.xlsx" \
  --sync-comp-roster
```

For production, invoke the script in the production container with
`--allow-production` after the dry-run manifest has been reviewed. Activation,
superseding the previous batch, and rebuilding the full comparison range occur
in one database transaction. The dry run lists any `compRosterMismatches`
without changing them. A write import rejects those differences unless an
operator explicitly supplies `--sync-comp-roster`; with that flag, roster
changes are locked and committed in the same transaction as workbook activation
and the serving-table rebuild. Re-importing the already-active file hash is a
safe serving-table rebuild that reuses the existing batch rather than creating
duplicate reference data.

The importer rejects unknown flags, unexpected unnumbered locations, incomplete
comparison-window endpoints, numbered stores missing from the database, and any
workbook store whose comp indicator changes within the file. An older report
cannot replace a newer active report unless an operator deliberately adds
`--allow-rollback`.

Because the serving table intentionally does not invent store-days from Excel,
preflight also verifies that every nonzero mapped workbook day has an existing
Plum or check-source key. Zero-value workbook-only days are allowed and counted
in the manifest; a nonzero workbook-only day blocks activation so it cannot be
silently omitted from report totals.

For the September 15 file, the dry run identifies Alexandria (#171) and
Washington Avenue (#251) as database-comp/workbook-non-comp. The explicit sync
flag applies exactly those audited differences. Future roster differences use
the same review-and-approve path instead of silently changing report membership.

The Excel binary is intentionally not committed. The database stores all
comparison-window rows needed for reconciliation plus the original filename,
worksheet row numbers, and file hash.

## September 15, 2026 baseline

The supplied workbook validates to:

- source SHA-256:
  `c7e661deceddd200b2ffeb06ad2666731f6fd7145b5ee41db4926289236880fc`;
- report date `2026-09-15` and comparison range
  `2025-01-06` through `2025-09-16`;
- 12,093 raw rows: 12,052 mapped rows across 53 stores and 41 unmapped lab
  rows;
- 11,068 mapped store-days backed by a Plum/check source key and 984
  workbook-only store-days whose sales and transactions are both zero;
- mapped sales of `$16,372,832.89` and 1,676,524 transactions;
- mapped comp sales of `$15,185,068.30` and 1,564,611 transactions; and
- normalized import SHA-256:
  `771b0af3db20a7334e66164e3ed33b9b314bcb9b723034d5954c986552a4bdd8`.

With the audited comp-roster sync, September 15 current sales of `$57,346.45`
compare with prior-year system sales of `$61,231.97` and comp sales of
`$57,701.64`. The resulting headline changes are `-6.3%` system and `-0.6%`
comp, matching the sent workbook.

The 41 unmapped rows are retained for audit. Huntsville Lab contributes $25.38
and four transactions in the comparison window; Headquarters Lab contributes
zero. They remain outside store-based system totals until a real store mapping
or an explicit system-only adjustment policy is approved. Workbook absence is
not treated as a deletion: for example, the database-only $3.49 / one-transaction
row for store #252 on September 14 remains on the normal source path. This keeps
the promised “preserve legacy when workbook data is missing” behavior and is a
known difference from literal row-for-row workbook replacement.
