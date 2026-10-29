# Shopify Sales API

The frontend is named **Shopify Sales** at `/app/analytics/shopify-sales`. Existing
DBAC endpoint names remain unchanged for compatibility.

Authenticated `GET /dbac/sales` and `GET /dbac/orders` require
`dbac.sales.read` access. `dbac.sales.manage` includes read access and permits
pricing, mapping and review changes. Administrators receive both capabilities
automatically. Non-admin accounts need an explicit DBAC grant; Dunn brand access
and restaurant assignments alone do not grant Shopify access. Shopify orders remain
scoped to `dunn_brothers` / `dunn-brothers-coffee.myshopify.com`. Reporting reads
existing `serving.shopify_orders` and `serving.shopify_order_items`, with no
Athena queries or reporting writes.

## Access and account setup

Migration `0065_dbac_access.sql` adds `public.dbac_access_grants` and
`public.users.access_profile`. It seeds no users or grants. Administrators keep
their normal application access and can view and manage Shopify Sales without
a separate grant. Active non-admin DBAC accounts need an explicit `read` or
`manage` grant.

To add Shopify to an existing non-admin account, save a `read` or `manage` grant
and keep its role, `access_profile`, franchisee and store permissions unchanged.
The grant adds Shopify capabilities to the account's existing access. Removing
it removes only those capabilities; it does not remove restaurant access or
turn the account into an administrator.

For an account restricted to DBAC and the three restaurant reports, use
`access_profile = 'dbac_reporting'` and assign its Shopify grant in the same
transaction. This profile allows only the existing Dunn Daily, Weekly and
Hourly dashboards, the Weekly store drilldown, and Shopify Sales. The account
can still open its account page and log out. Its restaurant brands and stores
come from the existing franchisee/store permissions; this feature creates no
stores and adds no restaurant access. A reporting account without restaurant
access can use Shopify without assigning a restaurant brand.

The optional profile and Shopify grant are separate: deleting a grant revokes
Shopify access while retaining any existing three-dashboard restriction. Do not
change an account's profile when granting or revoking a feature unless a change
to its broader application access is also intended.
Missing grant tables deny non-admin DBAC access. Authentication rechecks active
status, role, profile and grants on each request, so revocation applies to
existing sessions.

Apply the migration before assigning non-admin DBAC accounts. With no grants,
administrators can still view and manage Shopify Sales, while other accounts
cannot. Administrator access follows the current database role, not an email
allowlist or a stored DBAC grant. This policy does not change account roles,
restaurant brands or store assignments.

Both routes accept inclusive `start`/`end` dates, `comparison=prior|yoy`,
`source=all|shop|subscriptions|draft_orders`, and comma-separated `payments`. Omitted payment
filters include every status; an empty value selects none. Orders also accept
`page`, `pageSize` (maximum 100) and `q` (order ID/name, maximum 100 characters).

## Financial events

When the existing order table has the financial-history columns from migration
0053, the response uses `financialBasis: "sales_events"`. Reporting reads each
immutable sale's agreement date in **America/Chicago**, including financial
activity on orders placed before the selected dates. Tests are excluded;
cancelled, unpaid and completed draft-origin orders remain eligible.

Amounts are signed decimal strings from Shopify's [Sale API](https://shopify.dev/docs/api/admin-graphql/latest/interfaces/Sale).
They are converted to integer cents before summing. `totalAmount` already
includes discounts and taxes, so merchandise net is `totalAmount - taxAmount`.
Product `ORDER` and `UPDATE` events contribute that net plus signed before-tax
discounts to gross, and signed before-tax discounts to discounts. `RETURN`
events contribute the negative merchandise net to sales reversals. Negative
`UPDATE` quantities can reverse a price contribution; they remain gross/discount
changes rather than returns. Adjustment sales contribute to merchandise net
and signed reversals. Shipping, tax, duties and other charges remain separate;
total sales sums their signed amounts with merchandise. Gift-card purchases
are excluded from sales, following [Shopify's sales report definitions](https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/default-reports/sales-report).

`refunds` is retained as an API field name for compatibility and means **sales
reversals** in event mode, rather than cumulative payment refunds. Net sales
already includes these dated reversals; callers must not subtract them again.

Financial totals, source/channel summaries, order rows and pricing receipts also
expose optional `invoiceAdjustmentAdded` and `invoiceAdjustmentReversed`, both
nonnegative amounts, before signed pricing contributions cancel. Their difference
is the existing net `invoiceAdjustment` (`currentAdjustment` on receipts).
For example, restoring $179.98 of fully discounted merchandise and reversing it
in the same reporting range produces added $179.98, reversed $179.98 and net $0,
while Shopify net merchandise and Sales reversals can both remain $0. The split
uses each product adjustment's sign, including signed edits, and adds verified
missing merchandise only on its existing sale date. Source/channel summaries
include corresponding `comparisonInvoiceAdjustmentAdded/Reversed` fields.
Unavailable histories/currencies keep the split null; snapshot reporting omits it.
Existing sales, discount, reversal, pricing, date and eligibility rules are unchanged.

Overview chart points and source/channel summaries additionally expose `shipping`
and `comparisonShipping`. These use the same filtered financial events, dates,
completeness checks and comparison availability as their net-sales fields.
Shipping amounts include signed shipping reversals and exclude shipping tax.
The UI's optional Include freight basis is `netSales + shipping`, never
`totalSales` (which can also contain taxes, duties and fees). API `netSales` and
item values are unchanged; including freight never changes AOV. These fields read
already captured data; there is no database migration, backfill, new query or
Athena scan. Legacy snapshot mode supplies the existing captured shipping totals
for its placed-order cohorts rather than claiming event-date accounting.

`orders` counts distinct real orders **placed** within the dates, regardless of
payment or cancellation. `activityOrders` counts placed orders plus earlier
orders with financial activity (or an uncollected possible update). API `aov`
(Average order value) uses initial product sales after discounts plus applicable
reporting pricing adjustments, divided by those same orders placed. It excludes
shipping, tax and later edits/returns. Automatic FH recovery, saved discount
decisions and verified missing merchandise are applied to each placed order's
initial product evidence, with a verified order amount added once. The period's
net `invoiceAdjustment` is never used as the AOV numerator: it can contain
returns or edits of earlier orders. Current/comparison totals, channels and
sources use this same cohort basis. Missing initial product evidence or unresolved
initial merchandise makes AOV null; a verified zero remains zero. Incomplete
activity on an older order can withhold period sales while a fully verified
placed-order AOV remains available. Quantity is the signed net product quantity.

A history is usable only when its version, complete flag, parent updated
instant, capture instant, IDs, event counts, currencies and signed values are
consistent. Duplicate sale IDs, unsupported future sale types, partial captures
and histories older than the current order return unavailable financial values.
Missing histories remain visibly unknown, never empty zero ledgers or silent
snapshot replacements. A stale older order updated during/after the period is
included conservatively even if its saved event extent has no overlap.
Coverage supplies current, comparison and item last-year completeness and
missing-order counts. If any applicable history is incomplete, aggregate sales,
quantity, source sales and chart values stay null. Individual complete drawer
rows can still show their verified contributions. A product with unknown
quantity can retain known money while its quantity stays null.

Item identity uses variant ID, with product/SKU/title fallback for deleted or
custom variants. SKU alone is insufficient. Item net and quantities come from
actual dated product events, with **no snapshot revenue allocation**. Events
without a matching captured item remain explicitly identified as Unidentified
item. Non-item adjustments form an Order adjustments row. This preserves the
same net-sales basis across Overview, sources, products, charts and the drawer.

The orders drawer includes orders with period activity, so its row count can
exceed orders placed. `date` remains the captured creation date;
`placedInPeriod` distinguishes earlier placements. Money columns represent
**period contributions**, not lifetime order balances. `subtotal` remains a
compatibility alias for period net. `placedOrders` matches the Overview count;
`financialComplete` marks each row's evidence.

If financial columns are not installed, `financialBasis: "order_snapshots"`
explicitly identifies the legacy mode: latest `current_subtotal` for eligible
orders placed in the dates, allocated item net, cumulative captured refunds and
exclusion of cancellations. Tax-inclusive or mixed-currency snapshots lack
sufficient evidence and return null. This environment fallback is never used
to mask an incomplete financial ledger once the event schema is available.
Snapshot-mode AOV is null because current subtotals cannot establish the initial
financial agreements and reporting pricing adjustments required by its definition.

## Optional FH Roasted invoice values

Migration `0056_shopify_invoice_reporting.sql` adds one application-owned JSONB
column, `invoice_reporting`, to **existing** `serving.shopify_orders`. No new
table, ingestion permission or Athena query is required. The serving sync's
explicit-column upsert preserves this column. This migration and the P8 import
have been applied to the isolated child database only.

When financial accounting, classifications and this column are available,
`capabilities.invoiceValues` enables a separate optional reporting basis. Existing
`netSales`, discounts, shipping, total sales and item values are unchanged.
The main AOV uses the applicable initial-order merchandise adjustment as described
above, independently of this optional invoice-value view.
For confirmed FH Roasted orders whose initial merchandise was entirely free
because of recoverable discounts, `invoiceAdjustment` restores those signed
before-tax discounts on zero-net product events. Signed returns/updates reduce
the recovered amount. Partially discounted orders and other channels retain
Shopify net sales. Complete histories with only zero amounts and zero discounts
contribute zero without blocking invoice comparisons; this uses the captured
ledger and does not assert that no external invoice exists. A later positive
merchandise event resolves an initially zero price, retaining its activity date.
Zero-priced merchandise with shipping charges or other financial evidence but
no recoverable merchandise price still makes `invoiceSales` unavailable and
increments `missingInvoiceOrders`. A sale and refund that net to zero do not
qualify as an always-zero history. Incomplete/stale histories remain unavailable.
This is the approved FH invoicing convention, not proof of payment or a general
rule to ignore discounts.

The sales overview also uses this approved merchandise recovery on sales-event
dates: `netSales + invoiceAdjustment + shipping`. It does not use workbook
freight or move events to invoice dates. The API retains original Shopify
amounts and exposes the adjustment separately on current/comparison totals,
channel/source summaries, their series, and order rows. Comparison series and
summaries use `comparisonInvoiceAdjustment`; missing original-price counts are
exposed as `missingInvoiceOrders` and `comparisonMissingInvoiceOrders` so a
known recovered subtotal can remain visible with a flag.

The missing-price view uses the permission-checked
`GET/POST /api/dbac/channels/missing-prices` endpoints. It lists only unresolved
FH prices in the selected fiscal period. A DBAC manager supplies the confirmed
merchandise total (excluding shipping and tax) and a source reference. Explicit
zero is allowed. The decision is stored as `invoice_reporting.merchandiseResolution`
in the existing order row and audited in the existing channel audit/revision
tables; no new tables or IAM permissions are required. It adds a separate
adjustment on the original sale's date without rewriting Shopify amounts.
Changed financial evidence invalidates the decision and reopens the flag.
Concurrent/stale saves are rejected, and item edits/returns require source
review instead of guessing how an original price should be allocated.

`invoiceFreight` uses a validated external record for FH Roasted, or actual
nonzero Shopify shipping sale/return evidence when no external record exists.
A discounted list shipping rate does **not** establish an invoiced charge.
Always-zero histories without external freight evidence contribute zero freight;
priced merchandise with explicit undiscounted zero shipping events also supplies
zero. These exceptions do not replace stale or conflicting external records.
Missing evidence remains null with `missingFreightOrders`; a recorded zero is
confirmed free freight. Other channels retain net Shopify shipping. Records
include the order ID, currency, amount, freight date, workbook hash/row and a
financial-events fingerprint. A changed financial ledger invalidates the record
for review; refreshing unchanged parent metadata does not. External freight
replaces the FH freight contribution rather than being added to it twice.

The same fields propagate to current/comparison totals, daily/chart points,
source/channel summaries and order details. Merchandise follows the selected
date basis described below; external freight follows its recorded workbook
revenue date. Reads include older orders with a freight record in the period.

Import a bounded, reviewed workbook range using:

```sh
APP_ENV=staging node --import tsx src/scripts/import_shopify_invoice_freight.ts \
  --source ../scratch/shopify/mappings/DBAC_Wholesale_CPG_Dashboard.xlsx \
  --start 2026-08-10 --end 2026-09-06
```

Add `--apply` after reviewing the dry run. The script requires the isolated child,
a confirmed FH mapping, complete USD history and exact merchandise reconciliation.
It imports only freight, including explicit zeros; it does not copy workbook
product revenue over Shopify. Conflicting existing records or nonzero Shopify
shipping reject the transaction. Successful imports use the existing mapping
audit/revision tables; identical reruns are no-ops.

P8 (August 10–September 6, 2026), all 21 orders: **$3,092.33 Shopify net +
$8,175.83 recovered merchandise = $11,268.16 invoice merchandise**, plus **$173.37
recorded freight = $11,441.53**. Financial histories, mappings and Shopify totals
were unchanged. Freight for other periods/future orders still needs captured
shipping evidence or a reviewed invoice source; it is never guessed.

FY2025 P8 has 25 matching workbook orders with $10,191.46 merchandise and
$227.95 validated freight. Four extra zero-value orders no longer suppress its
comparison; the additional captured order #36135 contributes $92.66 merchandise
and explicit zero shipping. Including that order gives $10,512.07 with freight,
so the unexcluded invoice comparison is +8.84%. Under the subsequently approved
workbook exclusion policy below, #36135 is excluded in Invoice values only:
the prior invoice total becomes $10,419.41 and growth becomes +9.81%. Its captured
Shopify sale remains available with Invoice values off. The reviewed FY2025
freight import and exclusion decisions are child-database only.

## Sources, comparisons and bounded reads

### Reviewed workbook exclusions

The simplified UI fixes invoice values, freight and fiscal LY, and displays only
Wholesale, FH Roasted and CPG. Permission-checked
`GET /dbac/workbook-exclusions?year=all` (also the default without `year`) lists
saved, currently valid exclusions across the reviewed workbook range,
**December 29, 2024–October 2, 2026**, inclusive. An optional `year=YYYY`
restricts the result to that fiscal year independently of Overview. The response
includes `coverage: { start, end }` and only fiscal periods overlapping coverage,
with their original calendar boundaries. It returns the order/customer identifiers,
mapped account name, category, Shopify order date and workbook cutoff; no contact
addresses or credentials. It requires the same DBAC read capability and
no-store policy as sales. This is a read-only view with no assignment controls
or new-customer flags, and no further financial changes.

`invoiceValues=true` applies explicit historical exclusions saved under
`invoice_reporting.workbookExclusion`. The same eligible order set feeds totals,
comparisons, channels, charts, item quantities, order counts, paginated details
and CSV exports. Omitting the flag (or `false`) retains every captured Shopify
order under the usual filters. Date basis is independent of this value mode.

Each decision identifies the Shopify order and confirmed customer ID, business
category, original reporting date, workbook SHA-256 and covered dates. It is
valid only for that order/customer/category/date; changed mappings or invoice
dates invalidate it. No rule checks workbook membership on incoming orders.
Future orders and unmapped customers are never excluded by default. Workbook
absence means a user-approved reporting exclusion, not a confirmed cancellation
or duplicate. Raw financial events and mappings are preserved.

The local review CSV is
`scratch/shopify/reconciliation_2026/order_reconciliation_tracker.csv`.
It contains exclusion decisions and separate known timing/freight/tax issues;
the latter stay included. Its companion `workbook_invoice_exclusions.json`
contains the explicit reviewed IDs. Editing the CSV does not silently update
the database. Apply a reviewed manifest with:

```sh
APP_ENV=staging node --import tsx src/scripts/import_shopify_workbook_exclusions.ts \
  --source ../scratch/shopify/mappings/DBAC_Wholesale_CPG_Dashboard.xlsx \
  --manifest ../scratch/shopify/reconciliation_2026/workbook_invoice_exclusions.json
```

The default is a dry run. `--apply` is restricted to the isolated child database;
it verifies each order is absent from the entire workbook, rechecks customer
mappings and coverage, preserves date/freight evidence, and records reversible
before/after values in the existing audit table. Identical reruns are no-ops;
conflicting decisions or concurrent changes abort the transaction. No new
tables, IAM policies, Athena queries or recurring exclusion jobs are introduced.

### Invoice / sales date switch

The frontend defaults to `dateBasis=invoice`; `dateBasis=sales` restores the
Shopify financial-event dates. Older API callers that omit it retain sales dates.
The selection applies to current/comparison totals, channels, charts, items and
the order drawer. Invoice mode projects the initial ORDER agreement and order
count onto the reporting date. Subsequent edits/returns keep their activity dates.
It does not rewrite the original ledger, order date, amounts or classifications.
Invoice values and Include freight remain independent amount controls.

`invoice_reporting.dateEvidence` holds version, order ID, date, actual date basis
(finalized invoice, planned invoice/ship, or entered), workbook hash and source
row. Unrecorded dates fall back to the Shopify order date; the info panel counts
fallbacks. Order CSVs retain placed dates alongside reporting dates and evidence.
Date evidence is independent of financial-event fingerprints; it can coexist
with freight evidence without invalidating captured Shopify freight.

```sh
APP_ENV=staging node --import tsx src/scripts/import_shopify_invoice_dates.ts \
  --source ../scratch/shopify/mappings/DBAC_Wholesale_CPG_Dashboard.xlsx
```

The importer resolves unique order references within the shop, verifies every
date, and defaults to a dry run. `--apply` is restricted to the isolated child.
It merges only date evidence in a transaction, preserves existing fields and
records its audit in the existing channel audit/revision tables. Exact reruns
are no-ops; conflicting evidence requires review. No new tables, permissions,
migration or Athena scans. The current workbook supplies 690 dates (281 finalized,
96 planned, 313 entered). Future invoice dates need a new reviewed source import;
they are not inferred from payments or fulfillment.

This switch does not backfill missing invoice prices/freight or guarantee parity
with the workbook's invoice totals. Date basis and comparison calendar are
independent selections.

### Fiscal periods

`GET /dbac/fiscal-periods` reads Dunn Brothers rows from the existing
`public.fiscal_periods` calendar, with the same DBAC read capability
and no-store response policy as sales. It returns the fiscal year, period number,
inclusive dates and today's Central Time date. No schema or DSR changes are needed.

Sales and order requests accept `fiscalPeriod=2026-P8` alongside start/end. The
range must start at that period's first day and end within it. Full periods
compare with the entire matching period in the previous fiscal year, or the
immediately preceding fiscal period. Partial periods compare the same number of
elapsed days, capped at the comparison period's end. Fiscal rows are read in the
same snapshot transaction as sales; duplicate/overlapping rows are rejected.
Missing comparison calendar rows return null comparison dates and values rather
than a guessed date shift. Items continue to compare with the same period last year.

Optional `fiscalHorizon=quarter|year` expands the fiscal-period anchor to its
three-period quarter (P1–P3, P4–P6, P7–P9 or P10–P12) or twelve-period fiscal year.
It requires `fiscalPeriod`; omitted horizon or explicit `period` retains the
period behavior. The range must start on the horizon's first day and end within
it. The selected calendar must contain every constituent period with contiguous
dates; incomplete or conflicting selected calendars return 503. Invalid anchors
or dates return 400. YoY uses the same quarter/year last fiscal year; prior uses
the preceding quarter/year, including Q1 to prior-year Q4. Partial horizons align
elapsed days and cap at the target end; complete horizons use the complete target.
Missing comparison horizons remain unavailable. This applies to sales, order
drilldowns, item comparisons and pricing, and `filters` echoes `fiscalHorizon`.

For example, FY2026 P8 (August 10–September 6) compares with FY2025 P8
(August 4–31), including the correct offset after a 53-week year. A full P8
previous-period comparison uses all of the five-week P7. Chart comparisons align
by day offset; excess comparison days are included in the final interval so no
revenue is omitted. Requests without `fiscalPeriod` retain calendar comparisons.
No Athena scans or data writes are performed.

Source metadata is usable only when `source_metadata_snapshot_id` equals the
current `order_snapshot_id`. Without any valid metadata, source filtering is
disabled. Web and Shop creation sources or a captured Shop / Online Store sales
channel map to Shop; Recharge source `294517`, `subscription_checkout`,
`subscription_contract`, `subscription_contract_checkout_one` or an exact
Subscription tag map to Subscriptions. Other app IDs without channel evidence
remain Other. Completed `shopify_draft_order` / `draft_order` orders are real
orders; without separate Shop/Subscriptions evidence they appear under
**Draft-created orders** (`draft_orders`), which is also available as an order
source filter. This category describes how the order was created, not whether
it is wholesale or paid. Their existing eligibility, financial events and
contribution to All remain unchanged.
Missing/stale source evidence stays unclassified. Filtered results carry a count
and warning when unclassified orders are omitted. Source comparisons are null
if the comparison has unclassified activity, even when the all-orders comparison
is available. Populate source fields using the [source enrichment guide](../dbacMetadata/README.md).

Each source row supplies placed count, gross, discounts, reversals, net, AOV,
net-sales share and comparison net/share with a sparkline on the same event-date
basis. Share values are fractions, not percentages. A zero/missing net-sales
denominator returns null share rather than inventing a percentage.

Without a fiscal selection, the comparison is an equal-length immediately preceding period or the calendar
period last year, clamping February 29 to February 28. Items always compare
against last year. Chart bins contain 1 day (up to 60 days), 7 days (up to 366
days), or 30 days. Periods align by sequential day offsets, preventing repeated
comparison revenue on leap days. Actual comparison dates are returned for
tooltips. History bounds indicate captured extent, not proven completeness;
unavailable periods return null. Reporting history starts January 2024.
Selectively captured older orders can contribute later events but cannot
establish pre-2024 comparison completeness.

Payment filters use each order's **current captured status**, not its status
when a historical sale happened. All payment statuses remain the default.

Reads use one read-only repeatable-read transaction and a 15-second SQL timeout.
Requests are bounded to ten years, 100,000 orders and 300,000 lines, with explicit
shorter-range errors instead of truncation. Values are SQL parameters;
identifiers are internal allowlisted schema capabilities. Missing serving tables
return 503. The API exposes no customer addresses or other PII.

Run `node --import tsx --test src/services/dbacSales/*.test.ts` from the backend.

## Live reconciliation — October 5, 2026

The completed historical repair retained 19,843 current financial histories,
45,486 distinct sale events and 28,158 order lines. Every normalized financial
history matched its retained source, and all 19,836 existing fulfillment
histories remained intact. No new permanent tables or IAM grants were required.

Live source, item, chart, paginated drawer/export and monthly sums reconcile
across the YTD, prior and one-year periods. January 1–October 1, 2026 matches all
eight Shopify screenshot figures: gross $548,712.36, discounts $95,209.28, sales
reversals $16,658.53, net $436,844.55, shipping $15,383.76, taxes $448.51, total
$452,676.82 and 5,603 placed orders. There are 5,606 orders with period activity;
three earlier orders contribute reversals without adding placed orders.

The newer capture for October 3, 2025–October 2, 2026 contains five October 2
evening orders absent from the original screenshot. Their exact contributions
explain every monetary/count difference: +$250 net, +5 orders, +$260 gross,
+$10 discounts, +$16 shipping, +$6.49 tax and +$272.49 total. Existing records
must not be removed to force an earlier screenshot's totals.

Desktop/mobile checks verified complete coverage, the signed breakdown, period
CSV, item net conservation, chart draw animation and no horizontal overflow.
Final reporting verification read Neon directly and submitted no Athena SQL.

## Comparison chart date coverage

Overview, source and item charts retain every date in their comparison period.
If the previous year includes an extra leap day, the final chart interval absorbs
the remaining comparison date instead of dropping its sales or quantity. This
applies to daily, seven-day and thirty-day intervals in both event and legacy
snapshot reporting; unavailable comparisons still remain unavailable.

## Business category mapping

`businessChannel=all|ecomm|wholesale|fh_roasted|cpg|unclassified` optionally filters
sales, item comparisons, sources and the orders drawer. Category summaries always
show the full five-category partition within the active date/source/payment
scope. Missing classifications remain Unclassified. Financial facts and mapping
evidence share the same repeatable-read transaction. The All report retains its
previous arithmetic and remains available if the mapping schema is not installed.
See [category setup and review](../shopifyChannels/README.md) for schema,
authorization, the child-only workbook import and rollout instructions.

### Historical workbook cutoff for the sales-only page

`workbookHistory=true` applies validated historical workbook omission decisions
in Shopify sales mode, without enabling invoice prices or dates. Both Shopify
order dates and saved exclusion reporting dates must fall within the reviewed
workbook's December 29, 2024–October 2, 2026 coverage and the individual decision's
covered dates. The first revenue date sets the lower bound; the Dashboard as-of
date sets the upper bound, even though the sheet contains future-dated entries.
The fixed FY2026 P10 cutoff (2026-10-05) remains an additional guard. Outside
reviewed coverage, saved customer-ID mappings classify orders automatically;
workbook membership is irrelevant. Explicit order overrides
retain precedence. Unmapped customers are not guessed into a channel.

The same eligible order cohort drives totals, comparisons, series and order lists.
The read-only exclusions endpoint retains historical flags and groups them by
Shopify order date to agree with this page. Decisions still require matching
customer/channel and verified coverage. The October 2 workbook cannot establish
absence on October 3–4. No new exclusion records, customer mappings, tables or
IAM changes are created by this change. API consumers omitting workbookHistory
retain their previous sales behavior.
