# Shopify Sales

Top navigation contains **Overview**, **Item performance** and **Flags & mapping**.
Flags & mapping groups
Order review, Order lookup, Companies, Customers and Order pricing; links from sales and
between management screens open the appropriate subsection. Returning to Flags & mapping
retains the last subsection. One combined flags badge remains visible there.

Lists share a dashboard-scoped memory cache for up to 60 seconds. Tab switches
reuse loaded data, then refresh stale lists in the background. Company and
customer lists load independently, while changes invalidate only affected
resources. Leaving the dashboard clears the cache and aborts its requests.
Financial receipts and save tokens are never cached: pricing can supply the
first fresh receipt with the list, then fetches a fresh receipt on each later
selection or tab revisit. Historical review reads only workbook-flag candidates,
and pricing lists retain the selected reporting range without loading every item's receipt.

## Order lookup and shipping

**Order lookup** finds a captured, non-test order by its order number across all
dates. Its **Order details** view uses the existing sales destination editor.
Its **Shipping** view shows original Shopify shipping, the charge used for
reporting, later shipping changes/refunds and the shipping counted in sales.

A shipping correction sets the original shipping charge before tax and refunds;
it does not add a second shipping charge. Later Shopify edits and refunds retain
their original dates. **Use Shopify shipping** removes the saved correction.
Corrections require a reason and an explicit preview/save, with an optional
invoice reference. The preview shows this order's affected fiscal periods,
channels and reported sales. Shipping changes preserve existing sales inclusion
decisions, merchandise pricing and raw Shopify evidence.

The authenticated account and time are recorded in shipping history. Versioned
save tokens reject changed orders or outdated previews. If Shopify's initial
shipping evidence changes later, the saved correction needs review and reporting
uses the source shipping until it is reconfirmed. Later refunds alone do not
invalidate the correction. Shipping decisions are stored separately in
`invoice_reporting.shippingDecision`; no new table is required.

## Fiscal range picker

The header follows the supplied Range segmented-control HTML: stacked Brand and
Year fields, **Period / QTD / YTD** pills, and a contextual Period or Quarter
selector. Period starts on the fiscal period containing yesterday. QTD groups P1–P3, P4–P6,
P7–P9 or P10–P12; YTD starts at P1. All dates come from the brand's fiscal
calendar. All reporting scopes stop at yesterday in Phoenix (T−1), while
completed quarters and historical years include their full dates. Periods with
no completed day are disabled. The fiscal calendar API keeps actual `today`
separate from `reportingThrough`, with `reportingTimezone: "America/Phoenix"`;
API report requests enforce the same cutoff. Transaction dates remain in
Central Time, so the reporting day does not advance during the hours when
Chicago has reached tomorrow but Phoenix has not.

Last year's comparison starts on the first day of the same fiscal period,
quarter or year and uses the same inclusive elapsed day count, capped at the
target's end. Completed scopes compare complete fiscal scopes, including their
actual 52/53-week lengths. The summary below the tabs shows both date ranges and
day counts, with distinct **This year** and **Last year** groups.
Overview, channels, Item performance, CSV exports, order lists and pricing
drilldowns preserve the selected scope. Historical flag links include the
constituent periods for both years. Missing calendar evidence remains unavailable.

Quarter/year requests include `fiscalHorizon=quarter|year` alongside the selected
`fiscalPeriod` anchor; both participate in request and cache identity, even when
PTD and QTD initially have identical dates. The local preview uses the branch's
backend on port 4100 (frontend 3100) so the extended filter is evaluated by the
matching code.

## Item performance v1

Item performance ranks individual product variants and custom item lines by
signed net units in the selected fiscal period, alongside the same fiscal period
last year. Search product name, variant or SKU; click a row to open its units
trend and channel split, then return to the same leaderboard. Variants remain
separate so bag sizes and pack counts are not combined. Order adjustments are
kept out of product rankings. Missing values remain unavailable, and zero or
negative comparison quantities do not produce misleading growth percentages.
The item detail's **Net units** and **Last year** captions include compact,
muted date ranges, as do its channel headers and mobile row labels. These use
the API's selected dates and `itemComparisonPeriod` directly.

Item channel metrics reuse the channel summaries already calculated by the
sales API and its dashboard cache; opening an item sends no extra request.
Item money remains Shopify merchandise after discounts/reversals, excluding
shipping, tax and order-level pricing corrections. It is labelled separately
from Overview reporting sales. Existing inclusion decisions and workbook flags
apply to units and product sales. No tables, migrations or Athena queries are
added.

## Customers v1

The **Companies** tab, available to DBAC managers, lists application companies, their channels and
linked-customer counts. Clicking a company opens its name, channel and paginated
list of linked customer names and Shopify IDs, with a Link customers action.
Missing captured profiles retain their linked IDs with an unavailable name.
Search the list or create a company with a name and
channel. Creation performs the existing versioned preview/save internally,
records the authenticated saving account and time, and changes no sales until a
customer is linked. Company names are checked for duplicates after normalizing
case and whitespace. Company creation does not query order history or Athena.
Company records are not written to Shopify. Company editing, deletion and
merging are outside this version.

The company's linked-customer list includes **Unlink** beside each customer.
It opens the same reason, preview and save flow used on the customer page,
without leaving the company. Saving refreshes the linked list, company counts,
customer orders, flags and sales; cancelling or previewing changes no mappings.

**Link customers** opens Customers with that company preselected. The
**Customers** tab starts on unmapped profiles, with Mapped and All filters.
Search all captured profiles by name, email, customer ID or order number (with
or without `#`). **Link to company** or **Edit mapping** links the selected
customer to a company or directly to a channel; changes require preview and
save. A company can also be created from the linking form.

**Remove mapping** opens a separate removal form with a required reason. First
preview the existing orders' automatic channels, then save the removal. This
clears only the customer's saved company/channel link; individual order channel
assignments, saved inclusion/exclusion decisions and workbook flags remain.
The preview labels product amounts before discounts and preserves individual
order assignments. Mapping history is filtered to the selected customer before
pagination and displays the changing account's name/email, with the original
recorded identity retained when an account is unavailable.

Each customer has a paginated list of all captured non-test orders, including
orders currently excluded from sales. Include/Exclude opens the order receipt,
the amount currently counted, and the before/after contribution by fiscal
period. Saving requires a reason and preserves who changed it and when.
**Default** removes the individual choice and restores the existing workbook or
automatic rule. Customer mapping counts ordinary orders automatically while
preserving saved exclusions, workbook flags and category overrides. The page
does not silently approve historical flags or turn missing amounts into zero.

Order decisions affect reporting across all dates, including later reversals.
They persist through Shopify refreshes. Stale save tokens require reloading the
order; missing financial history prevents explicit inclusion. When a customer
decision controls a historical flag, the old workbook screen displays that fact
and directs edits to Customers.

## Current workbook reconciliation view

The active Overview follows the original `DunnSalesApp.dc.html` composition:
a large sales figure and animated interactive trend, compact five-channel rail
with order counts/sparklines/comparisons, Orders/Average order value/Discounts/Sales reversals,
Sales mix and a By channel table with order drilldown and CSV export. The channels
are E-commerce, Wholesale, FH Roasted, CPG and Unclassified. The total and mix now
include all five. Channel selection focuses the hero, graph and summary metrics;
the channel rail and table retain all five for context.

Fiscal year/period and same-period-last-year comparison remain. Items, invoice
controls, previous-period controls, theoretical margin and generic attention
cards stay hidden. Amounts are Shopify net merchandise sales plus pricing
adjustments and captured shipping on financial-event dates, with all payment statuses included.

**Average order value** uses the API's existing `aov` field: initial product value
after discounts plus applicable initial reporting pricing adjustments, divided by
the same orders placed in the range. This includes restored original FH Roasted
merchandise value and saved merchandise decisions. Shipping, tax, later edits,
returns and pricing-adjustment reversals are excluded. Channel averages are
weighted by their placed-order counts, not averaged equally or calculated from
the activity-date headline total. Missing initial prices on any nonzero-order
channel, unknown currency and zero orders remain unavailable. Earlier orders
with period activity do not enter the denominator; missing activity on those
older orders does not hide an otherwise known initial-cohort average. Values
retain their precision until currency display rounding. The card, channel table
and CSV label this metric **Average order value**. Snapshot-only fallback data
cannot establish the initial agreement and its pricing adjustments, so this
metric stays unavailable until initial order history is available.

By channel shows **Shipping** immediately before **Sales incl. shipping**.
Shipping is the recorded customer charge net of shipping reversals; external
freight costs are excluded. The footer and CSV include shipping totals, and
unavailable shipping remains unavailable instead of becoming zero.

When a pricing adjustment includes reversed value, its table cell shows the
net amount with cents, the amount added and the amount reversed. **Review
reversals** opens that channel's orders with recorded reversed pricing value,
preserving the selected reporting range and opening a qualifying order rather
than the newest unrelated order. Pricing receipts retain captured cancellation
status and the amount currently counted in sales. Returns and price edits can
reverse reporting value even when
Shopify's recorded merchandise reversal is $0. The channel CSV keeps the net
Pricing adjustment and adds separate positive-magnitude Added/Reversed columns;
missing breakdown evidence stays blank. Existing sales totals and captured
Shopify reversal amounts retain their definitions.

The Order review tab opens **New orders**, with a separate **Historical** section.
Historical defaults to all workbook years, independently of the Overview
selection, grouped by fiscal year and period. Its separate Year filter
only offers covered years. The reviewed window is December 29, 2024 through
October 2, 2026 inclusive; flags and the review pages are scoped to that
window (and the chosen review year). Older orders use normal saved customer-ID
mapping and explicit order overrides, without workbook absence checks. Unknown
IDs are not assigned a made-up channel merely because they are older.

Overview shows one review button under Unclassified when the selected fiscal
period or its last-year comparison has pending flags. Its count combines both
years. Opening it shows only those two periods, grouped by year and expanded,
including an explicit empty state for a year without flags. **All periods**
deliberately returns to the broader queue.

Historical contains workbook flags with full-page receipts; the old
**View unclassified orders** modal button has been removed. The Unclassified rail links to
these flags through period-specific review links. Excluded historical
orders are visible here for review, but are not relabelled or added to Unclassified
sales. They remain excluded from all sales totals until the reporting decision
changes.

**New orders** starts October 3, 2026, the day after workbook coverage ends.
Unmapped default E-commerce orders are flagged when original product value
exceeds $200 before discounts, excluding shipping and tax. This uses complete
initial product financial events, not a snapshot proxy. Unmapped post-cutoff business, address and customer-identity hints also appear,
with a distinct reason, while their recorded sales default to E-commerce.
Hints and amount alone never replace an explicit customer/company mapping or
order override. Historical classification and workbook decisions are unchanged. The queue is grouped by fiscal
period, with Needs review and Reviewed views; clicking opens a full-page receipt,
customer identity, products and the amount currently counted.

New orders and Historical both have a **Reason** column. New orders show every
applicable reason in plain language, including the exact customer/order business
tag when captured; the order review shows the same reasons. Historical reasons
identify workbook absence or the recorded review decision. These explanations
do not change flag eligibility, classification, pricing or sales inclusion.

Keep as E-commerce / Dismiss flag records an awareness-only decision for that
order. Reopen returns it to pending; neither action changes sales, pricing or
inclusion. Link customer to a company opens the existing customer mapping page;
Assign this order only uses the existing versioned order-channel override.
**Exclude order** is available directly on pending and reviewed new-order
receipts. It opens a server-calculated preview of sales and order-count changes,
including a $0 sale whose order count falls from 1 to 0. A reason is required.
**Exclude order and mark reviewed** saves this order's exclusion and flag
acknowledgment in one transaction, with both reviewed evidence tokens and audit
records. It preserves customer mapping, other orders, pricing and Shopify data.
The receipt and reviewed list identify orders **Excluded from sales**, and the
receipt shows the account, time and reason. Duplicate exclusion is disabled.
Excluded receipts also offer **Undo exclusion and reopen flag**. Its preview
shows the restored channel, sales and order count. Saving with a reason removes
only this order's exclusion, preserves its existing channel override and
customer mapping, and reopens the flag in the same transaction. The receipt
then shows **Included in sales** and **Needs review**; history identifies the
reversal, account, time and reason. **Reopen flag (keep excluded)** explicitly
reopens review without restoring sales.
Authenticated actor/time/reason and decision history are retained. Meaningful
receipt, customer or mapping changes reopen dismissal, while capture timestamps
and ordinary payment/fulfillment updates do not. `invoice_reporting.ongoingReview`
is independent of workbook and financial review evidence and preserved by the
serving sync. No additional tables, migration, IAM grant or Athena scan is needed.

Click a historical flag to open **Review order**: the captured customer, receipt,
payment/cancellation status, and this order's sales contribution by fiscal period.
DBAC managers can **Keep excluded**, **Include** in its confirmed customer category, or
**Reopen review**, with a required reason. The preview also shows order-count
changes, even for $0 sales. The **Reviewed** view and each order's decision history
retain who decided, when, and why. Saving affects only that order's reporting;
customer defaults and Shopify records are unchanged.

Original workbook evidence is retained. Financial, pricing or identity changes
invalidate an earlier decision and return the order to **Needs review**, excluded
until reviewed again. Missing financial history blocks inclusion. The default
remains excluded; selecting an option alone never saves a decision.

Requests retain `dateBasis=sales`, `invoiceValues=false` and `workbookHistory=true`.
Validated historical workbook omissions before FY2026 P10 remain excluded, while
orders from October 5, 2026 onward use saved customer-ID mappings without Excel
membership checks. Explicit order overrides retain precedence. The reviewed
workbook ends October 2; October 3–4 absence is not inferred. Missing financial
history remains unavailable rather than zero.

### Order pricing

The **Order pricing** tab, missing-price flags and order drawer links open one
selected order's receipt. The original merchandise and discounts appear separately
from the amount counted in the selected fiscal period. Default pricing keeps
partial discounts deducted; only fully discounted FH Roasted merchandise with a
recorded original value is automatically restored. Missing original prices stay
flagged while known amounts, such as shipping, remain counted.

DBAC managers can keep a discount, restore product discounts, enter a verified missing
merchandise total, or reset to the default. Unsaved changes preview the order,
channel and all-channel period totals, with dated impacts for activity outside
the selected period. Returns remain signed and shipping discounts are never
restored. Taxes and external invoice freight are excluded. Non-default decisions
require a reason/source and an explicit save; the Shopify record is unchanged.

The bottom of each pricing receipt shows the saving account, timestamp and
source. Expand **Pricing history** to see earlier product amounts, discount
decisions and resets to automatic pricing, newest first. Save timestamps use
Phoenix time with an explicit MST label; financial activity dates remain Central.
History is read from the existing audit records, including legacy missing-price
confirmations, and does not change the order's sales calculation.

`GET/POST /api/dbac/channels/order-pricing` requires DBAC read access
for reads and manage access for saves, using the existing `invoice_reporting` JSON and audit/revision tables. Financial fingerprints
invalidate stale decisions; optimistic tokens prevent saving over changed data.
Historical workbook exclusions remain excluded. No new schema or IAM permissions
are required.

The sections below document the broader retained components and API capabilities;
they are not all exposed on the simplified reconciliation page.

Invoice values now sends `invoiceValues=true` to both sales and orders APIs.
Toggling it refetches the reporting cohort so reviewed historical workbook
exclusions affect amounts, counts, comparisons, charts, items and exports
consistently. Turning it off restores all captured Shopify orders. The existing
info panel explains the exclusions; there is no automatic exclusion of future
orders or change to the underlying customer mapping. See the backend's
[reviewed workbook exclusion workflow](../../../../gcp-backend/src/services/dbacSales/README.md).

The **Shopify Sales** module uses captured Shopify data at
`/app/analytics/shopify-sales`; `/app/analytics/dbac-sales` remains an alias.
Internal module IDs and `/api/dbac/*` endpoints remain stable. It appears under
Analytics with server-issued `dbac.sales.read` or `dbac.sales.manage` access.
Administrators receive both permissions automatically and retain their normal
application access. Other accounts need an explicit DBAC grant; Dunn restaurant
membership alone does not enable Shopify. It is not in the Beta group. Backend
routes independently enforce read/manage access.

A grant on a `standard` account adds Shopify to its existing modules. Its
restaurant brands, stores, role and profile stay unchanged. A `read` grant opens
reports without editing; `manage` also enables Shopify management without
granting unrelated administrator tools.

Non-admin accounts with `accessProfile: "dbac_reporting"` see only the existing Dunn Daily,
Weekly and Hourly dashboards plus Shopify Sales. The Weekly store drilldown
remains available. Their restaurant data still uses the existing store
permissions; no dashboard stores or sales data are changed. With no Shopify
grant, the profile stays restricted to the three restaurant dashboards.

Readers can view reports, items and orders and export reporting data. Management
tabs, correction links, price editing and mapping loaders are not mounted
without `dbac.sales.manage`. A Shopify-only reporting account can open the
module without being assigned a restaurant brand. See the backend
[access and account setup](../../../../gcp-backend/src/services/dbacSales/README.md#access-and-account-setup)
for the migration and later account assignment. No accounts are assigned by this
change.

Overview follows `scratch/dbac_frontend/drive-download-20261001T204445Z-1-001/DunnSalesApp.dc.html`: a sales hero above Channel mix and By channel on the left, with a sticky Channels rail on the right. Items follows the later `modified.html` prototype. The dashboard fills the available app content width. Its visible header places the Shopify Sales title at the top left and keeps a Brand selector visible with Dunn Brothers as its single available option, above the Overview/Items tabs. Its header, chart, summaries and tables share the page background and alignment, with whitespace and dividers separating sections instead of rounded card frames. The desktop rail shares the page background without a surrounding card or vertical divider; on smaller screens it becomes a full-width section. Items uses the same continuous page layout. The four hero summaries are Orders, Average order value, Discounts and Sales reversals. A compact, initially collapsed Sales breakdown adds gross, discounts, reversals, net, shipping, taxes, any other charges and total sales. The current chart line turns green/red/neutral with the aggregate comparison and shows a dotted comparison average. Hover or keyboard inspection updates the hero's amount/date and reveals the comparison line. Timeframe controls sit below the chart. The nine-column channel table sorts and exports CSV; rail rows include real sparklines and comparison pills. Missing financial or comparison evidence remains unavailable instead of becoming zero.

The Overview and selected-item current lines draw from start to finish with the prototype's exact 900ms `cubic-bezier(0.3, 0.7, 0.2, 1)` animation and normalized SVG path length. It replays when a new selection loads or Overview remounts, and when an item is selected through its bar or the product selector, switched to another product, or changed between quantity and net sales. Hover inspection and resizing do not restart it. Reduced-motion preferences show the complete line immediately. Comparison lines and the all-items bars remain static.

The date picker defaults to the fiscal period containing yesterday in Phoenix,
compared with the same fiscal period last year. Fiscal year and period
selectors reuse the DSR's brand calendar. Completed periods compare in full;
period-to-date compares the same elapsed days, capped at the prior period's end.
Previous period selects the actual preceding fiscal period, including its full
week count. The fiscal label, selected range and comparison dates stay visible.
Fiscal quarters and fiscal YTD use the same completed-day cutoff.

Custom dates retains editable start/end dates and a keyboard-accessible calendar.
An exact full-period range is recognized as that fiscal period; other ranges and
the existing presets use calendar comparisons. Draft selections only refresh on
Apply. Cancel, Escape and outside dismissal preserve the range and other filters.
The picker remains available across tabs, loading and errors; calendar-load
failures have a retry action. Missing prior calendar rows leave current values
visible and show comparison unavailable. ALL starts no earlier than January 2024,
because selectively captured older orders are not a complete reporting history.

Payment defaults to All statuses, including unpaid orders. Individual payment
statuses remain optional filters. Comparison values come from the API. A small
info icon beside the title opens concise sales/date/order definitions and
contextual limitations. It is closed initially, supports keyboard access and
dismisses on outside clicks or focus. Actionable missing-history, currency, tax
and partial source-filter notices remain visible when they affect the figures.

Order types are Shop, Subscriptions and Draft-created orders, using the backend's classification. These options are disabled when source metadata is missing; All remains available so the user can recover from a source-filter error. Source shares are fractions in the API and are displayed as percentages. When the source breakdown contains unavailable orders, one short inline note confirms they remain included in All; the info popover explains that missing or outdated labels prevent classification. Completed orders whose captured source is `shopify_draft_order` or `draft_order` appear in Draft-created orders (`draft_orders`), unless captured channel/tag evidence already identifies Shop or Subscriptions. This category describes how the real order was created, not its payment status or whether it is wholesale. It can be selected independently in the order-type filter; when business mapping is unavailable, it also has a purple marker in the fallback source breakdown and rail; drawer labels and CSV exports use the same readable category name. Other remains available in the breakdown for the remaining captured sources. Pending means payment pending, independently of fulfillment status. Theoretical margin and Needs attention are intentionally absent. The category reads existing source metadata and needs no schema change, backfill, IAM update or Athena query.

Financial reporting uses the API's `financialBasis: "sales_events"`: sales, edits, returns and adjustments belong to the date Shopify recorded that activity, converted to Central Time. Net sales already includes merchandise discounts and reversals; the separately displayed Sales reversals amount must not be subtracted again. Shipping and tax activity, plus any duties or fees, contribute to Total sales rather than merchandise Net sales. An order placed before the selected dates can contribute activity in them. Orders counts non-test orders placed in the selected dates, including cancelled orders, and does not increase for those earlier orders. Average order value uses initial product value after discounts and applicable initial reporting pricing adjustments, before later edits or reversals, divided by the placed-order count. Optional payment filters use captured current payment status; All includes paid and unpaid sales.

**Include freight** is an optional toggle beside the Overview amount's label,
off by default. It displays **Sales incl. freight**: net merchandise sales plus
shipping charges after shipping reversals, excluding taxes, duties and fees.
It uses the same selected dates, channel, source and payment filters. In event
mode, freight follows each shipping event's Central Time date, including shipping
adjustments on older orders. All-channel views include each channel's shipping;
selecting Wholesale limits the hero to Wholesale while the full channel rail and
table remain visible. The headline, graph/table, rail sparklines, mix shares,
comparisons, sorting and channel CSV all use the selected basis. CSV labels and
filenames identify freight inclusion. The toggle does not issue another API
request and persists across filter/tab changes until the page is reloaded.
Product amounts and the detailed sales breakdown remain merchandise-based
or separately itemized. Average order value includes initial reporting pricing
adjustments and excludes shipping and tax; the order drawer keeps its explicit
net/shipping/tax/total columns. Missing shipping remains unknown, including with an older API response.
No saved financial values, schemas, ingestion jobs or permissions are changed.

`coverage.financialComplete` and the separate Overview/Items comparison-completeness flags control availability. A missing, outdated or incomplete ledger does not become a zero or silently fall back to the latest order snapshot. A visible note gives the affected order count, and amounts, quantities and affected comparisons remain unavailable. Complete histories can validly produce zero or negative values. Older installations without the financial schema may return `financialBasis: "order_snapshots"`; the page retains their legacy Refunds labels and snapshot definitions. That mode describes lifetime captured refunds on the selected placed-order cohort and is not interchangeable with event-date reporting.

Items includes every dynamic item/variant in the API result, including variants sharing a SKU and items present only in the last-year comparison. Paired bars rank all variants by net sales or quantity; selecting one shows its trend and updates its summary/table. Catalogues above 24 variants use a bounded, keyboard-accessible chart scroller; the prototype's 19 sample rows fit without this limit. Item comparison always uses last year independently of the Overview comparator. Selected-item charts use labeled axis gutters and a dashed comparison line. The API bins longer date ranges into intervals; the charts therefore describe values/trends, not necessarily individual days. In event mode, item amounts and signed quantities follow recorded activity dates, including returns. The API preserves financial adjustments without an item in an explicit Order adjustments group, and missing item identities appear as Unidentified item; their amounts are not guessed or spread across other products. Snapshot mode retains its explicitly described allocated item-net estimates. Negative values and unavailable values remain distinct. The searchable, sortable items table is collapsed initially.

View orders opens the prototype's 960px desktop drawer (full width on mobile), with server pagination and order-number search across the filtered result. It shares all date/source/payment filters; source-table links can open just that source's orders. Event-mode columns show each order's contributions to period gross, discounts, reversals, net, shipping, tax and total, alongside current statuses and Shopify links. Placed date remains a CT calendar date. Earlier orders with activity in the selected dates are identified below that date; they can make the drawer's record count differ from Overview's placed-order count. Missing ledgers show History incomplete with unavailable amounts, rather than snapshot money or zero. CSV explicitly exports the visible page and the same period contributions, adds placed-in-period and history-completeness columns, preserves missing and signed values, and neutralizes spreadsheet formulas. Snapshot mode retains its legacy subtotal/refunded columns. Escape, backdrop, keyboard focus trapping and focus restoration are supported. Fetches include credentials and an AbortController; response keys protect against stale search/page results. No customer contact information is requested or displayed.

The orders drawer uses one keyboard-focusable area for vertical and horizontal
table scrolling. Column headings stay visible while rows scroll, and the search
and pagination controls stay fixed. Channel drilldowns share this drawer.

Loading states mirror the active tab: Overview has placeholders for the sales amount, comparison, date, chart, four metrics, five-row channel rail, channel mix and channel table; Items has summary, product selector, metric toggle and paired-bar placeholders. Known navigation and date/payment controls remain usable while data loads. The orders drawer retains its headers and shows skeleton cells, count and pagination summary during fetches, search and page changes. A single screen-reader status announces each load, decorative placeholders are hidden from assistive technology, and reduced-motion preferences disable the animation.

The module calls `/api/dbac/sales` and `/api/dbac/orders` through the existing application proxy. It has no sample-data fallback, new chart dependency or direct database access. It uses the application CSS color tokens and inherited Poppins font, with responsive SVG charts and tables.

For a new environment, before enabling source-specific reporting, apply migration `0052_dbac_shopify_source_metadata.sql`, deploy the updated serving worker, and complete the [source metadata enrichment](../../../../gcp-backend/src/services/dbacMetadata/README.md). This adds fields to the existing order table and repairs prior snapshots from retained raw packets without Athena or IAM changes. The existing serving worker now updates source labels and matching snapshot markers with each order; enrichment is a targeted repair, not an extra recurring job. Until metadata is current, source filters and comparisons remain limited and the page explains the unavailable rows. Production source refresh was deployed October 2 and 250 affected snapshots were repaired; all 19,634 orders have current source labels. Stored financial/item/fulfillment data is unchanged. Manual source validation, restricted-writer rollback tests and zero-query sync replay passed; the next automatic run with new publications remains to be observed. Beta access itself does not deploy or configure this pipeline.

Event reporting requires the additive `0053_shopify_financial_history.sql` migration and financial-history capture in the existing orders pipeline. The UI does not create tables, change runtime grants or run Athena queries. Source enrichment and financial-history completeness are independent: a known source does not prove complete financial history. Enabling the UI also does not complete a historical backfill; follow the API's coverage flags while it runs.

Validation:

```sh
node --import tsx --test src/features/dbacSales/*.test.ts
node --import tsx --test src/lib/auth/moduleAccess.test.ts
npm run typecheck
```

Tests cover shop-timezone and leap/DST dates, invalid Custom ranges, missing/zero financial evidence, fractional shares, variant-preserving search/sort, explicit empty payment scope, authenticated/cancellable requests, CSV escaping and API errors. Financial presentation tests additionally cover active-tab comparison completeness, incomplete histories, signed/null quantity totals, an earlier order's period reversal without double subtraction, and exact nullable period values in CSV. Visual verification compares both tabs to the approved HTML at desktop/mobile widths, including the HTML's own sample data supplied only through an intercepted test response. The regular local preview and shipped page always use the real API. Browser checks cover selected-item metrics, payment/date changes, chart keyboard controls, source-table sorting/export and drawer search/pagination/export/focus restoration.

Animation verification compares Overview and selected-item current paths against the `DunnSalesApp.dc.html` Overview at 0, 225, 450 and 900ms on desktop and mobile. It checks matching draw progress, replay after date/product/metric changes, bar and dropdown selection, stable animation during inspection/resizing, static comparison lines and immediate rendering with reduced motion.

Date-picker browser checks cover Apply issuing one refresh, draft edits and Cancel/Escape/outside dismissal issuing none, calendar keyboard navigation, same-day leap dates, invalid ranges, preserved source/payment/comparison filters, preset synchronization, both tabs, and desktop/mobile layouts down to 320px.

Info-popover browser checks cover mouse/Enter opening, Escape/Close focus restoration, Tab/outside dismissal and mobile containment down to 320px. Complete, current/comparison-history gaps, unavailable source labels, legacy snapshots, missing currency and partial source filters retain their appropriate values and concise availability notices without showing repeated calculation paragraphs.

Source-table links open orders only for supported filters (Shop, Subscriptions
and Draft-created orders). Other and Source unavailable remain readable but
noninteractive; they do not fall back to an All-orders drawer. The general
View orders action continues to open the currently selected scope.

## Business categories and management review

The original HTML's five channels (E-commerce, Wholesale, FH Roasted, CPG and
Unclassified) appear in the right-hand rail, Channel mix and By channel table.
There is no extra category tile strip above the sales hero. A compact Channel
filter sits with the other header filters and remains available in Items.
Selecting a rail row or filter changes the hero, chart, metrics, items and
View orders, independently of creation source and payment. As in the HTML,
all five channel rows remain visible: unselected mix entries dim and the selected
table row highlights. The table/CSV footer totals all displayed channels; a row
opens that channel's orders while View orders keeps the selected scope.
Unclassified has an amber marker and an inline Fix mapping action opening management
review. The page retains the app theme and Poppins font, visible brand/date
controls and the previously approved removal of theoretical margin and Needs
attention. When mapping is unavailable, the source breakdown is retained.

The order drawer and CSV include category/account. Channel CSVs contain the
full breakdown for the active dates, source and payment filters. The default view preserves Shopify sales amounts. The separate Invoice values
basis below recovers eligible FH merchandise and uses recorded freight.

**Needs review** requires DBAC manage access. It groups flagged customers across all captured
dates, with order lookup outside the selected reporting dates. Opening an order
shows its real customer ID, company, shipping/billing evidence, tags and products.
DBAC managers can assign a customer to an account/default category, choose E-commerce,
override one order, clear a decision, or acknowledge/reopen a financial flag.
Mixed-channel accounts default the editor to an individual-order decision.
Confirmed customer categories take precedence over Shopify tags, including new
conflicting tags. Individual order overrides, explicit review settings and stale
identity checks remain active. Unconfirmed customer links still use tag evidence
for review. Customer/account changes apply to existing and future orders; the required
preview shows historical impact and preserved overrides. Every save requires a
reason and the current preview, with stale changes rejected by the server.

Manage accounts supports new accounts, renaming and default-category/review
settings. Mapping history lists recent recorded decisions. The queue uses
loading placeholders, an empty state, error messages, pagination and responsive
layouts; dialogs support keyboard focus trapping and Escape. All endpoints require DBAC read access; changes and POST previews
require manage access. Contact evidence is returned only by permission-checked
review endpoints.

[Backend setup and rollout](../../../../gcp-backend/src/services/shopifyChannels/README.md)
describes the separate child database, migrations, workbook customer seed and
read-time classification. This branch does not deploy the feature to production.
Browser validation covers desktop/mobile rendering, real authenticated child-data
reads, order lookup, preview and overflow. `npm run test:dbac-sales` and
`npm run typecheck` cover the API/filter/CSV contracts.

Customer order review asks where each order's sales should go: follow the
customer mapping, choose a channel for that order, or do not count it in sales.
Choosing E-commerce moves the order there; it does not exclude it. Before saving,
the server calculates each affected channel and the total for every financial
activity period, including returns and the selected channel's pricing rules.
Restoring the customer mapping clears this order's channel and inclusion
overrides; historical workbook decisions remain in place. A channel selection
explicitly includes that order. Not counting it contributes zero everywhere.
Saving requires a reason and the reviewed version, and updates the channel and
inclusion together in one transaction. The customer mapping and other orders
remain unchanged. Order history retains the destination, reason and account
that saved each decision.

## Invoice values

The header has a separate **Invoice dates / Sales dates** switch, defaulting to
Invoice dates. Switching refetches summaries and orders; current and comparison
periods, items, charts and exports share that date basis. Invoice dates use the
recorded finalized date, then planned invoice/ship, then entered/order date.
Later edits and reversals keep their activity dates. The info popover explains
fallback coverage and the selected fiscal or calendar comparison. The order drawer shows its
reporting date, with original date/evidence on hover and in the CSV. Source,
payment, category and amount controls stay selected while switching dates.

Overview adds **Invoice values**, off by default, beside Include freight. It
recovers original merchandise discounts for FH Roasted orders that were fully
discounted under the approved invoicing convention. Ordinary discounts and other
channels retain Shopify net sales. Both toggles update the hero, chart, channel
rail, shares, table, comparisons and CSV together without fetching new data.
Missing invoice amounts or freight remain unavailable with a concise review
notice; switching off Include freight keeps known merchandise visible.

The collapsed Invoice breakdown shows Shopify net, recovered FH discounts,
invoice merchandise and, when selected, recorded freight. Item reporting
and Shopify discount metrics retain their captured Shopify basis. Average order
value includes applicable initial reporting merchandise adjustments, regardless
of the freight display toggle, and excludes shipping and tax. The orders drawer/export appends separate invoice merchandise and
freight columns, with missing-evidence review notes. No private contact evidence
is exposed by the sales endpoints.

P8 **August 10–September 6, 2026**, Channel **FH Roasted**: default net is
**$3,092.33**; Invoice values is **$11,268.16**; with Include freight it is
**$11,441.53**. The 21 P8 records reconcile to the workbook. Other invoice freight
is not assumed to be zero. Financial-event dates still control merchandise;
external freight uses its recorded revenue date. See the [API guide](../../../../gcp-backend/src/services/dbacSales/README.md)
for migration 0056, import validation and the deliberately limited invoice scope.
