# Shopify business categories

Permission-controlled category mapping for Shopify Sales. Reads require `dbac.sales.read`; changes and POST previews require `dbac.sales.manage`. Administrators receive both capabilities automatically. Non-admin accounts need an explicit DBAC grant; Dunn restaurant access alone does not grant Shopify access. See [account setup](../dbacSales/README.md#access-and-account-setup). Ordinary retail falls into **E-commerce**; approved business buyers map to **Wholesale**, **FH Roasted**, or **CPG**. **Unclassified** contains orders requiring a decision. These categories are independent of Shopify creation sources (Shop, Subscriptions, Draft-created). All sales, discounts, reversals, date attribution and payment calculations continue to use the existing financial reporting service.

## Customer mapping v1

The Customers tab manages application companies, not Shopify B2B company records.
Creating a company and linking a captured Shopify customer reuse the existing
account/customer assignment preview, revision and audit transaction. Customer
links apply to existing and future orders, preserving individual category
overrides and historical workbook decisions. New companies do not require
per-order review. The page retains existing review settings unless changed
explicitly.

`GET /api/dbac/channels/customers` lists mapped customers by default; `q` searches
all captured profiles by exact numeric/GID customer ID, name or email. Profiles
without orders can be linked. `GET /customer-orders?customerId=...` pages the
customer's captured non-test orders directly, including excluded orders. Both
require DBAC read capability and use bounded pagination. Identity joins use
the shop and Shopify customer ID, never the person's name or address.
Optional `accountId` scopes the paginated list to a current-shop company and includes all linked customer IDs, using the ID as a fallback name when the captured profile is missing, with the same access gate and existing tables.

`GET/POST /api/dbac/channels/customer-order-review` previews/saves Include,
Exclude or Default for one order. Decisions are stored in the existing
`serving.shopify_orders.invoice_reporting.salesInclusion` JSON and existing
revision/audit tables; no migration, IAM grant or Athena query is required.
An explicit decision takes precedence over workbook defaults, retains the
original workbook evidence, and affects every financial event and order-count
contribution for that order. Test orders stay excluded. Missing financial
history blocks explicit inclusion; partial merchandise pricing remains visibly
incomplete rather than estimated. Excluded orders remain in the customer list
so the decision can be undone.

These manual inclusion choices survive financial refreshes and customer remaps.
The save token still checks current financial, identity, mapping and decision
evidence, with the authenticated actor and audit entry committed atomically.
Default removes only this manual choice and restores the prior workbook or
automatic rule. Historical flag status reflects an active customer override;
the old workbook review cannot overwrite it. Pricing decisions retain their
separate policy and evidence validation. These controls change reporting only,
not Shopify orders, payments or invoices.

## Resolution and review

Precedence: an explicit order override, a customer-specific category, then the customer's account default. A customer may have one default account; many customers may belong to the same account. Shared or mixed-channel buyers can require per-order review, with order overrides supplying their exceptions. This phase does not implement address-specific automatic identity links, effective-date rules or full invoice-date accounting. A separate optional FH invoice-value basis is documented in the [sales API guide](../dbacSales/README.md).

Unmapped business tags, wholesale/invoiced products, matching known addresses, or original merchandise value **over $150 before discounts** enter review. Missing or stale order identity also enters review. Exact normalized shipping/billing addresses produce suggestions only; ambiguous addresses never confirm a mapping. CPG and Wholesale tags suggest categories for unmapped/unconfirmed customers. An explicitly confirmed customer mapping (`source: admin`) is authoritative: conflicting or newly added Shopify tags do not move its orders back into Unclassified. Workbook-only links still use the accepted-signal check until confirmed. Explicit account/customer review settings, stale identity and missing-invoice-value flags remain active. A saved order override takes precedence.

Zero-priced invoiced merchandise retains its category and carries a separate missing-invoice-amount flag. Fully discounted goods with recoverable original prices are not the same issue. Acknowledging a financial flag does not manufacture revenue, and changed evidence reopens it. Unclassified orders cannot be hidden by acknowledging their flags. No guarantee that tags/value rules discover every future business buyer is made.

The review queue groups customers (guest orders separately), across all captured dates, with priority for high-value and financial/conflict issues. It reads current retained evidence each time; no additional classification scheduler or backfill is needed. Existing identity and financial ingestion must remain current. Current mappings apply retrospectively and to upcoming orders; every change is previewed with affected historical counts and preserved overrides. The global order-number lookup resolves a captured order to its actual customer ID outside the current report date selection. DBAC managers can create/edit accounts, assign customers, override individual orders, remove assignments, acknowledge/reopen financial flags and inspect the audit history.

## Schema and rollout

1. Apply `0054_shopify_customer_capture.sql` if not present. It records the prerequisite identity schema from the separate capture workstream; this migration alone does not install or run the identity collector.
2. Apply `0055_shopify_channel_mapping.sql` with the backend database migration owner. It creates application-owned `accounts`, `customer_links`, `order_overrides`, `review_resolutions`, `revisions` and `audit` tables in `app_shopify_channels`. Public schema access is revoked. The backend database role must own or have the required schema/table/sequence privileges; ingestion roles do not write these tables. No AWS IAM or Athena changes are involved.
3. Preview the workbook import with the child database settings in `staging.env`:

   ```sh
   APP_ENV=staging npx tsx src/scripts/import_shopify_channel_mappings.ts --source /path/to/DBAC_Wholesale_CPG_Dashboard.xlsx
   ```

   Add `--apply` to install the seed on that child. Apply is intentionally restricted to `APP_ENV=staging`; promoting the data to another environment needs a separately reviewed rollout. The workbook is not committed. Imports preserve existing admin/customer mappings, reject malformed/duplicate references and ambiguous missing customer joins, and record a content hash. Order numbers are used once to resolve the workbook's customers, never as a future classification rule. This customer seed does not import invoice amounts. The separate audited P8 FH freight import is described in the sales API guide. Customers inherit account defaults when they agree; differing customer categories are explicit. Mixed-channel buyers and their accounts require order review.

4. Deploy the backend and frontend together after reviewing the PR. Without the category schema, the existing All-category report remains available, while explicit category requests return 503. The review screen reports the missing setup. Migrations and seed in this branch have been applied to the child database only.

## API and consistency

### Initial production promotion

Merging to `prod` deploys the application but does not run SQL migrations or
transfer the child database's approved mappings. Use
`src/scripts/promote_shopify_channel_state.ts` for the initial transfer to an
empty mapping destination. Existing production identity/financial capture is a
prerequisite; the tool never replaces those facts or customer profiles.

```sh
node --import tsx src/scripts/promote_shopify_channel_state.ts \
  --source-env staging.env --target-env .env \
  --artifact /private/path/shopify-promotion.json
```

Inspect the private artifact and require zero blockers. Then repeat with
`--apply --expected-plan-digest <digest-from-dry-run>`. The tool checks that the
source, destination, migration contents and approved snapshot still match. It
applies 0055/0056 and copies account/customer decisions, individual overrides,
audit history and order reporting metadata in one destination transaction.
It fails if destination mapping/reporting state already exists or financial,
identity or saved-review evidence conflicts. No AWS IAM changes or Athena
queries are involved. The source and target env files are parsed independently.

Artifacts contain private order evidence and must remain outside Git with mode 0600. A pre-write `.backup.json` records prior target values and inserted keys;
the `.applied.json` records successful completion. Check actor identities against
both databases before applying, and retain the previous production frontend and
backend image digests. Validate fiscal-period/channel totals and explicit read/manage
access after deployment. Roll back application images separately from database
decisions; any data reversal must compare current rows to the promoted snapshot
and preserve subsequent edits and audit provenance. Leave additive schemas in
place. A fresh workbook import is not a substitute for this transfer: it omits
later approved mappings and order reviews.

`/api/dbac/channels/{accounts,review,lookup,audit}` are authenticated reads. `POST /preview` evaluates an assignment; `POST /assignments` requires that exact preview token and mapping revision. Reads require `dbac.sales.read`; both POST endpoints require `dbac.sales.manage`. The actor is taken from the authenticated database user. No PII is logged; names, company/address and tag evidence is returned only by permission-checked review endpoints. Financial reporting responses contain category/account labels, not contact profiles.

Writes lock the per-shop revision, revalidate evidence in a repeatable-read transaction, preserve order overrides, and commit the decision and audit record together. Stale/concurrent/replayed saves return 409 and require a fresh preview. Reports read financial facts and classifications in one read-only repeatable-read snapshot. Missing category coverage becomes Unclassified, never discarded money. All five category totals partition the original financial report. Queue reads are bounded to 100,000 orders, return explicit limit errors, and paginate customer groups (at most 100 displayed orders per group; lookup can reach older exceptions).

### Order pricing reads

Permission-checked `GET /api/dbac/channels/order-pricing-list` returns period/channel
totals and lightweight order summaries without receipts or save tokens. It uses
the existing date, fiscal period, source and payment filters. Optional
`prefetch=true` also returns one fresh `initialOrder`: `reviewScope=all|missing|reversed`
and `reviewChannel=all|ecomm|wholesale|fh_roasted|cpg|unclassified` select the
initial receipt, and optional numeric `focusOrderId` prefers that order when it
matches. Otherwise, the first matching order opens. These options do not change
list totals; an empty selection requires no item-label query. Only the selected
order's labels are read separately; its amounts and token use the same fresh
financial snapshot as the list.

The `reversed` scope matches only a positive `invoiceAdjustmentReversed` in the
selected reporting window, including fully cancelled orders whose net adjustment
is zero. It never infers a reversal from negative net sales or unavailable data.
Summary rows retain `invoiceAdjustmentAdded/Reversed` so clients use the same
filter. Full pricing receipts expose captured `cancelledAt`, `paymentStatus` and
`fulfillmentStatus`, plus `invoiceAdjustmentReversalEvents`: the negative product
pricing contributions with their date, positive amount, action, agreement reason,
quantity, item title and sale ID. This distinguishes a product `RETURN` from an
`UPDATE` price edit; cancellation status remains separate evidence. Unknown
financial history returns a null event list. Receipt previews and saves are unchanged.

`GET /api/dbac/channels/order-pricing-order` accepts the same report filters and
a numeric `orderId`, returning one fresh receipt and its save token. The original
full `GET /order-pricing` and `POST /order-pricing` remain compatible. All reads
require DBAC read capability and retain `Cache-Control: no-store`; the backend
does not cache financial evidence or save tokens. Saves still revalidate current
evidence and commit the decision and audit together. No new schema is required.

Historical review reads only orders carrying workbook-exclusion evidence, then
validates their saved state and current classification. Mapping-state reads
batch the revision, companies, customer links, overrides and resolutions in one
live query. Broad Unmapped/All customer pages aggregate non-test captured order
statistics once; narrow searches and company pages retain scoped queries. These
optimizations preserve existing eligibility and review decisions without new
tables, IAM changes or Athena scans.

## Validation

### Historical workbook order review

`GET/POST /api/dbac/channels/workbook-review` resolves one existing historical
workbook-omission flag. GET returns the captured receipt, customer, per-period
sales and order-count impact, and decision history. Include/exclude/reopen writes
reuse `serving.shopify_orders.invoice_reporting.workbookReview` and the existing
revision/audit tables; the original `workbookExclusion` evidence is preserved.
There are no new tables or IAM grants.

The server derives the actor ID/name/email from authenticated user data. A locked,
repeatable-read transaction rechecks the evidence token, updates only the order's
reporting JSON and commits the audit entry and revision atomically. Changed
financial/pricing/identity evidence makes earlier decisions stale; those orders
return to pending and remain excluded. Inclusion requires complete financial
history and the original customer ID with a confirmed business category. It does
not change customer mappings or Shopify source records. A $0 order can still
change order counts and AOV, which the preview exposes.

The workbook-exclusions list retains all original flags with pending/resolved
counts, so reviewed orders and actors remain accessible. History reads are scoped
to the order and shop; the latest 1,000 events are returned with an explicit
truncation flag. Older events remain retained in the audit table.

`npm run test:dbac-sales` includes classification precedence, flags, identity freshness, mixed buyers, amount boundaries, address ambiguity, event partitioning, route authorization, and uninstalled-schema fallback. Frontend tests cover authenticated lookup/save, preview revisions, category filters and CSVs. Child-database checks cover create/preview/save/clear, stale-save rejection, acknowledgement/reopen, preserved overrides, all five filters and order pagination. Test overrides were cleared after verification; test audit history remains.

The approved workbook seed resolved 690 reference orders into 40 accounts and 48 customer links. January 1–October 1, 2026 category sums reconcile to the unchanged **$436,844.55 net sales and 5,603 placed orders**. These are Shopify net sales, not reconstructed workbook invoice revenue. Athena queries: **0**.

On October 7, 2026, the user approved **Sysco → CPG** as its account default,
with its customer inheriting that category and blanket per-order review disabled.
The workbook contains 20 CPG and 10 Wholesale Sysco orders. Those 10 Wholesale
orders now have explicit, audited order overrides; the only 2026 exception is
**#39415** (January 12). All 30 workbook classifications were verified after
the change. Thirteen older captured orders outside the workbook inherit the CPG
default; their individual categories have not been independently confirmed.
Existing financial totals and other accounts' decisions were unchanged.

This adjustment is saved in the **child database only**, using the existing
preview/save workflow. It is not a hardcoded customer rule or schema migration.
Preserve these account/customer decisions and order overrides when promoting
mapping data; a fresh workbook seed alone still holds mixed buyers for review.
New Sysco orders inherit the confirmed CPG default unless overridden or their
identity is stale; Shopify tags alone do not undo that confirmation.

Also on October 7, the user approved **Coffee Mill / Canteen → Wholesale**.
All 25 workbook references for that customer are Wholesale. Order **#43952**
had entered Unclassified because its captured tags included both CPG and
Wholesale. It now has an explicit, audited Wholesale override; the customer
also has an approved mapping inheriting the Wholesale account default and
accepting its Wholesale classification. The later confirmed-mapping rule keeps
that classification when future Shopify tags conflict. All 67 captured customer orders now classify as Wholesale, with none
remaining in review; the 42 outside the workbook inherit the approved default
and were not independently confirmed against invoice records.

This decision is saved in the **child database only**, through preview/save,
and must be preserved along with the Sysco decisions when promoting mapping
data. No classifier code or financial amounts changed. For FY2026 P8
(August 10–September 6), Wholesale is now **$15,134.94 net merchandise sales**
plus **$340 freight**, totaling **$15,474.94**, exactly matching the workbook's
total including freight. All-channel P8 net sales remains **$44,182.20**;
January 1–October 1 net sales remains **$436,844.55**. Other customers' decisions,
order overrides and financial flags were unchanged. Athena queries: **0**.

## FH invoice evidence — October 7, 2026

Migration 0056 adds `invoice_reporting` to the existing serving order table. The
separate child-only freight importer records workbook hash/row, dates, confirmed
zero charges and a financial fingerprint; it reuses the existing audit/revision
tables. It does not change customer defaults, order overrides or Shopify money.
The P8 import stored 21 records totaling $173.37 freight; a repeated import made
zero changes. Together with recovered fully discounted FH merchandise, the
optional invoice view gives $11,441.53; default Shopify net remains $3,092.33.
Future missing invoice freight appears in the sales view/order details, not as
a manufactured zero or an automatically acknowledged mapping decision.

## Confirmed account categories — October 7, 2026

The user confirmed all 40 workbook-backed accounts and their 48 existing customer
links. The isolated child now marks all those links as admin-confirmed (46 new
confirmations; two previously approved). Customer-specific categories, all 11
individual order overrides, account defaults and financial review decisions were
preserved. Every one of the 690 workbook reference orders was checked against
both its account and channel before applying the confirmation. The operation
used a locked mapping revision and recorded one before/after audit per changed
customer; it did not change sales or invoice records.

Only Brown's Ice Cream **#43821** changed category, from Unclassified to CPG.
P8 CPG is **$5,880**, Unclassified net is **$665.13**, and all-channel net remains
**$44,182.20**. All captured orders linked to these confirmed customers now have
a category. Unlinked customers still follow review rules; missing financial
amounts remain separate issues. Confirmation applies to future orders by the
same customer ID and never uses order numbers as the ongoing classification rule.
No additional tables, IAM changes, Athena scans or production writes were made.
