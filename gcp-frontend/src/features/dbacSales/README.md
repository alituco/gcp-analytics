# DBAC sales

The Dunn Brothers **DBAC sales** module implements the approved local sales prototype with authenticated, captured Shopify data. It is restricted through `useRequireAnalyticsModule("dbac-sales")`; the registry and backend determine authorized users and brands.

Overview shows captured net merchandise sales, orders, AOV, quantity, gross sales, discounts, cumulative refunds, shipping and tax. Date presets use Central Time calendar dates; Custom accepts an inclusive range. ALL starts no earlier than January 2024, because selectively captured older orders are not a complete reporting history. Prior-period and last-year comparison values come from the API. Missing financial or comparison evidence remains unavailable instead of becoming zero.

Order types are Shop and Subscriptions, using the backend's classification. Shop and Subscriptions options are disabled when source metadata is missing; All remains available so the user can recover from a source-filter error. Source shares are fractions in the API and are displayed as percentages. Unclassified, stale or incomplete capture warnings remain visible. Stable metric definitions are under **About these figures**. Refunds describe the cumulative refunded amount on orders placed in the selected dates, not refunds issued during those dates. AOV uses captured net merchandise sales divided by selected orders. Theoretical margin and Needs attention are intentionally absent.

Items includes every dynamic item/variant in the API result, including variants sharing a SKU and items present only in the last-year comparison. Paired bars rank all variants by net sales or quantity; selecting one shows its trend and updates its summary/table. Item comparison always uses last year independently of the Overview comparator. The API bins longer date ranges into intervals; the charts therefore describe values/trends, not necessarily individual days. Item net sales are allocated estimates from the captured order subtotal, explained in the API notes. Negative values and unavailable values remain distinct. The searchable, sortable items table is collapsed initially.

View orders opens a fixed, scrollable drawer with server pagination and order-number search across the filtered result. It shares all date/source/payment filters. Escape, backdrop, keyboard focus trapping and focus restoration are supported. Fetches include credentials and an AbortController; response keys protect against stale search/page results. Only captured order summaries are shown. No customer contact information is requested or displayed.

The module calls `/api/dbac/sales` and `/api/dbac/orders` through the existing application proxy. It has no sample-data fallback, new chart dependency or direct database access. It uses the application CSS color tokens and inherited Poppins font, with responsive SVG charts and tables.

Before enabling source-specific reporting, apply migration `0052_dbac_shopify_source_metadata.sql` and complete the [source metadata enrichment](../../../../gcp-backend/src/services/dbacMetadata/README.md). This adds fields to the existing order table and reads retained raw packets without Athena or IAM changes. Run enrichment after serving syncs so labels match the latest order snapshots. Until then, source filters stay unavailable, and the page explains that draft creation sources cannot yet be excluded. The module remains restricted to development/staging administrators while this rollout is pending.

Validation:

```sh
node --import tsx --test src/features/dbacSales/*.test.ts
npm run typecheck
```

Tests cover shop-timezone and leap/DST dates, invalid Custom ranges, missing/zero financial evidence, fractional shares, variant-preserving search/sort, explicit empty payment scope, authenticated/cancellable requests and API errors. Browser verification should cover desktop/mobile layouts, both tabs, selected-item metrics, payment/date changes, chart keyboard controls and drawer search/pagination/focus restoration.
