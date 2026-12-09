# Dunn Item Sales — Beta

- Route: `/app/analytics/item-sales`
- Frontend: `src/features/itemSales/`
- API: `/api/dunn/item-sales`
- Backend: `dunnItemSales` controller/repository and `services/dunn/itemSales/`

## Production beta

Item Sales appears once under **Beta Features** in the production sidebar and Analytics home, using live production data. The page shows its Beta status. It is available to standard Dunn analytics users without a preview-email grant. Existing ezCater Overview and COGS Item Pricing beta tools remain admin-only. Development-stage features retain their existing production restrictions.

The registry's `beta` flag controls grouping, independently of permissions. Item Sales uses Dunn's `ready` release stage so the approved audience can use it in production. Brand, capability and account-profile checks still apply to direct page access and every backend operation. Rusty Item Sales is unavailable in the registry and its API is not mounted in this release. Other Rusty dashboards and ingestion are unaffected.

## Access and shared groups

Corporate Viewers with Dunn Item Sales read and export access can search items, download one-off reports, and create, copy or edit shared Dunn groups. Platform Admins can also archive groups and view their change history. Store permissions apply to both catalog searches and exports. Saving a store as a group default does not grant access to its sales.

Groups store item IDs, exact observed POS names and optional default store numbers. IDs with different names stay separate. A pasted ID that has not sold yet can be saved as pending; select its catalog match after sales arrive before exporting its values. No pilot store roster or SKU list is prefilled.

Every create, change and archive is committed with an audit record containing the authenticated user's ID/email, time, version, readable changes and full before/after snapshots. History is collapsed by default below the page and includes archived groups. Optimistic version checks return 409 if another user saved first; the UI preserves the unsaved draft. No-op saves do not create history.

The page uses the existing selected brand and module access policy. Dunn is the only available brand in its selector, including for users with both brands. A Rusty-only user cannot open the page. API clients cancel old requests on unmount, including CSV responses that arrive after navigation.

## Tables and setup

Apply `gcp-backend/src/migrations/0069_dunn_item_sales_groups.sql` before deploying this page. It adds:

- `public.dunn_item_sales_groups`
- `public.dunn_item_sales_group_audit` (append-only)

Apply or verify `0068_item_catalog.sql` and a successful Dunn catalogue publication before enabling search. The production catalogue is already maintained by the existing serving sync; the API requires the same serving database. This Dunn release does not require Rusty's item-group migration or materializer changes.

The API uses existing Athena access plus PostgreSQL store totals. The [Dunn source contract](../../../../gcp-backend/src/services/dunn/itemSales/README.md) describes quantity, sales, deduplication and missing-data rules, including excluded refund quantities.

## CSV

One row per business date, selected store and selected item: `business_date, store_number, store_name, item_id, item_name, quantity_sold, net_item_sales, data_status, quantity_review_checks, net_review_checks`.

Sales are dollars after source item/ticket discounts. They are selected-item sales, not a reconciliation of all dashboard net sales. On an `unresolved_adjustment` row, each measure shows its confirmed subtotal. The two review columns give the number of receipts still in question for quantity and net sales respectively. Missing source data leaves values blank. A confirmed day without sales of the selected item has zero units and zero receipts under review. Dates are inclusive and can cross years; Dunn begins January 19, 2026.

Limits: 366 days, 250 items, 250,000 output rows. Search results are bounded and tell the user to narrow the search when truncated. Exports use the current item selection even if it has not been saved as a group.

## API

- `GET /bootstrap`: shared groups, accessible stores, latest available store-total date
- `GET /groups`, `POST /groups`, `PUT /groups/:id`, `DELETE /groups/:id` (archive)
- `GET /audit?groupId=&beforeId=&limit=`: paginated history, optionally one group
- `POST /catalog`: search text or item IDs, scoped stores
- `POST /export`: inclusive dates, scoped stores and exact item selections; CSV response

## Verification

Run `npm run test:item-sales` in both backend and frontend, plus typecheck/lint and the frontend build. Frontend tests render the actual Analytics home and Item Sales page, verifying one Beta placement, Dunn-only access/selector, existing admin restrictions and unchanged development visibility. Staging smoke checks cover durable history, archive, authenticated actor, stale saves and a bounded real Athena export. Verify the PostgreSQL prerequisites in each target environment before promoting the application.

Item search uses the PostgreSQL catalogue populated by the existing serving sync, with store authorization preserved. Typing and selected-item metadata requests do not query Athena. The daily sync discovers new item identities; CSV export still uses Athena. Discovery does not assign new IDs to a canonical product or infer their combo context.
