# Shared sales history

The shared views live in a private reporting schema. The separate PAR
registration step also adds restaurants to the application store directory. Dashboard routes can opt in separately after reconciliation. Keep a store
and business date access predicate on every reader, including comparisons.

## Data contract

- `sales_history.sales_daily` has one row per brand, internal store ID and
  business date. Weekly totals can roll up these days. Net, gross and tax
  use integer cents. PAR tax is unknown. Sales and traffic retain separate
  source labels so a store's corrected sales need not change its check count.
- `sales_history.sales_hourly` adds the source business hour to the key.
  Hours can exceed 23. Grouping by clock time requires a separate decision
  about dayparts. These rows can differ from daily sales. Never scale to fit.
- Both views reflect upstream changes immediately. The original reports
  stay in their current tables. The PAR archive is a single frozen release.
  Additional PAR exports require a separate ingestion path.
- `par_period` stores annual and year-to-date control totals. A missing
  daily extract is recorded as NULL daily_rows. `par_period_hour` holds
  the PAR time-of-day totals across the whole period. Summing either into
  the dated facts would double count revenue.

| Brand      | Daily input                                                                                                                                                     | Hourly input                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Dunn       | Resolved daily history with separate metric sources, including legacy checks and audited corrections                                                            | Existing serving hours                                                                                                        |
| Rusty Taco | Canonical daily POS, active per-field overrides, serving traffic fallback on eligible Plum days                                                                 | Toast during assigned periods. Otherwise use a whole valid native Plum report, falling back to serving hours when unavailable |
| MOOYAH     | Plum by default, including confirmed zeroes. A reviewed PAR interval takes priority before its Plum start date. PAR also fills missing days within mapped dates | Dated Plum hours only                                                                                                         |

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

## Register the reviewed PAR locations

After importing the archive, migration 0101 adds the twelve identified
restaurants and links their dated history. Run the preview on a test branch.
A preview rolls back the rows and schema, but PostgreSQL sequences may
advance. Use the explicit branch ID for every invocation.

```sh
npm run sales:history -- --branch "$BRANCH_ID" --register-stores
npm run sales:history -- --branch "$BRANCH_ID" --register-stores --apply
```

The command rejects pre-existing restaurant keys and unexpected Plum
eligibility. It compares every old daily row to the proposed result and
requires exactly 5,911 additional days. It checks the registered IDs against
access, reporting and invoice enrollments. Repeating the command after
registration checks the original rollout conditions without rewriting later
changes. Use `--verify` for ongoing sales checks after future directory changes.

Ten stores are active. Skillman and Houma retain separate closure statuses.
The new IDs can appear in staff directory lists. All twelve start outside
comp reporting with the inactive compatibility owner used by other
unassigned MOOYAH stores. Access remains governed by the ownership ledger.
Join `sales_history.store_directory` to the daily view on `brand_key` and
`store_id` to retrieve operator labels and evidence. These labels are a
dated snapshot. Historical owners may differ. Never derive permissions,
invoices or royalty obligations from the labels.

## Northborough daily POS transition

After registration, apply migration 0102 separately on a test branch and
then on the intended reporting branch.

```sh
npm run sales:history -- --branch "$BRANCH_ID" --northborough
npm run sales:history -- --branch "$BRANCH_ID" --northborough --apply
```

Store 257 uses PAR through January 20, 2026, and Plum from January 21.
The mapping stores the first Plum business date. The selection only
excludes a Plum row when an eligible PAR day actually exists for that store.
The five original Plum amounts and transaction counts remain visible in
`par_review` next to the PAR amounts. The hourly view is independent.

The migration checks full-row differences against the previous daily result
for every brand and requires exactly five dated replacements. The corrected
totals must match both PAR summaries, and the first positive Plum day must
retain its source. Reconciliation counts the five replacements separately
from new dates. A repeat invocation verifies the transition without rewriting
it. Other stores retain their original source rules.

## Dashboard rollout

Apply 0103 and 0104 in order after 0102. The first creates nine disabled
switches. The second narrows the MOOYAH lookup to approved transitions.
When applying 0104 in an owner transaction, snapshot the previous daily view
in a temporary table and compare every column in both directions with
`EXCEPT ALL`. Roll back if any rows differ. Verify the report sources using
`sales:history -- --verify` before enabling dashboards.

Each authenticated sales request chooses one reader for its duration. The
application caches only the list of enabled pages for ten seconds. Without
this configuration the original readers remain active. No request parameter
can choose a reader. Scheduled reports, invoices, royalties and exports are
outside the opt-in routes.

- Dunn uses the independently resolved daily sales and traffic for daily
  and weekly metrics. Dayparts and hours retain the hourly feed.
- Rusty Taco weekly metrics use the resolved daily figures and keep the old
  store-day only when a shared record is missing. This preserves 2024 and
  periods with no report. Explicit zeroes take priority. The weekly store
  list still requires activity this year or last year. Newly covered dates
  can therefore surface a previously authorized restaurant in an old week.
  Late business hours wrap to local clock hours on the same business date.
  Sales channels and revenue centers keep their own detailed sources.
- MOOYAH preserves the current roster for each page and account. Only a
  reviewed transition allows dated PAR history before a store's first
  Plum date. PAR-only locations, annual totals and period-hour summaries
  cannot supply dashboard facts. Weeks including an unknown tax amount
  omit the cash-flow breakdown. Reported sales and checks remain available.

Check all stores, one authorized store with bounded dates, prior-year
comparisons, and the cutover window on an isolated copy. Compare response
data with the deployed code, original readers, and enabled switches.
After deployment change one brand or page at a time, then check the
running backend. A rollback uses the same update with false.

```sql
UPDATE sales_history.dashboard_sources SET enabled = true
WHERE brand_key = 'dunn_brothers' AND dashboard = 'daily';
SELECT * FROM sales_history.dashboard_sources ORDER BY brand_key, dashboard;
```

## Exceptions and rollback

```sql
SELECT disposition, store_number, store_name, min(business_date), max(business_date),
       count(*) AS days, sum(net_sales_cents) AS par_cents, sum(plum_net_sales_cents) AS plum_cents
FROM sales_history.par_review WHERE disposition <> 'included'
GROUP BY 1,2,3 ORDER BY 1,2;
```

The archive import alone creates no directory entries. Store numbers identify locations
within MOOYAH only. Keep supplier codes separate even when they resemble store
numbers. The mapping is limited to the first and last dates in the daily
archive for that store. If a directory match disappears, the row returns to
review. Keep the original PAR and Plum values for overlapping dates.

Each operation rolls back its own transaction on failure. Disable all dashboard
switches and allow outstanding requests to finish before isolating the schema. After registration,
renaming the reporting schema alone does not reverse directory additions.
Check for new references and ownership before any directory correction.
If the new schema must be isolated, first check for new consumers and
dependencies, then rename the private schema in an owner transaction. Keep
the archive available and do not drop dependent objects.
