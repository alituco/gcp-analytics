# Shared sales history

This is a private reporting schema. Existing application tables, dashboards,
billing, store permissions and scheduled jobs remain independent. No report
reader has been changed. Use a store and business date access predicate on
any future reader, including aggregate queries, exports and comparisons.

## Data contract

* `sales_history.sales_daily` has one row per brand, internal store ID and
  business date. Weekly totals can roll up these days. Net, gross and tax
  use integer cents. PAR tax is unknown. Sales and traffic retain separate
  source labels so a store's corrected sales need not change its check count.
* `sales_history.sales_hourly` adds the source business hour to the key.
  Hours can exceed 23. Grouping by clock time requires a separate decision
  about dayparts. These rows can differ from daily sales. Never scale to fit.
* Both views reflect upstream changes immediately. The original reports
  stay in their current tables. The PAR archive is a single frozen release.
  Additional PAR exports require a separate ingestion path.
* `par_period` stores annual and year-to-date control totals. A missing
  daily extract is recorded as NULL daily_rows. `par_period_hour` holds
  the PAR time-of-day totals across the whole period. Summing either into
  the dated facts would double count revenue.

| Brand | Daily input | Hourly input |
| --- | --- | --- |
| Dunn | Resolved daily history with separate metric sources, including legacy checks and audited corrections | Existing serving hours |
| Rusty Taco | Canonical daily POS, active per-field overrides, serving traffic fallback on eligible Plum days | Toast during assigned periods. Otherwise use a whole valid native Plum report, falling back to serving hours when unavailable |
| MOOYAH | Eligible Plum days, including confirmed zeroes, then PAR within mapped historical dates | Dated Plum hours only |

## Import and verify

Run from the backend source checkout with an owner connection in
`DATABASE_URL_UNPOOLED`. Get the target branch ID independently from the
intended project. Check the deployed backend before selecting the parent of a
test branch. The root workspace's Neon CLI default may point elsewhere.

```sh
npm run test:sales-history
npm run sales:history -- --branch "$BRANCH_ID" "$HISTORY_DIR" "$CURRENT_DIR"
npm run sales:history -- --branch "$BRANCH_ID" --apply "$HISTORY_DIR" "$CURRENT_DIR"
npm run sales:history -- --branch "$BRANCH_ID" --verify
```

HISTORY_DIR contains the 2024–25 annual and partial daily CSVs. CURRENT_DIR
contains 2026 coverage, completed daily sales and period hourly totals through
December 10. The parser ignores the December 11 partial. Keep these files
outside Git. The release digest pins the normalized records in export order.

The importer owns migration 0100. Run it on a production copy first. It
creates the schema and loads data in one repeatable-read transaction on a
fresh target. Preview rolls back. Apply commits only after raw record,
mapping, financial, provenance, uniqueness and grant checks pass. Rerunning
with files compares the stored data to the original archive. An existing
schema is never overwritten. The verify command checks current reporting
against the database sources without reading local exports.

Use `src/scripts/salesHistory/reconcile.sql` to compare each store/date/hour
to the previous sources and replay intended differences from raw reports.
`unexpected` and `duplicate_keys` must both be zero. The legacy comparison
includes authenticated brand-wide facts before viewer-specific restrictions.
Run viewer-scope and report-specific checks separately before adopting a view.

## Exceptions and rollback

```sql
SELECT disposition, store_number, store_name, min(business_date), max(business_date),
       count(*) AS days, sum(net_sales_cents) AS par_cents, sum(plum_net_sales_cents) AS plum_cents
FROM sales_history.par_review WHERE disposition <> 'included'
GROUP BY 1,2,3 ORDER BY 1,2;
```

No directory entry is created by the import. Store numbers identify locations
within MOOYAH only. Keep supplier codes separate even when they resemble store
numbers. The mapping is limited to the first and last dates in the daily
archive for that store. If a directory match disappears, the row returns to
review. Keep the original PAR and Plum values for overlapping dates.

On failure the initial transaction rolls back. After commit, application
rollback requires no data restoration because the old readers are still live.
If the new schema must be isolated, first check for new consumers and
dependencies, then rename the private schema in an owner transaction. Keep
the archive available and do not drop dependent objects.
