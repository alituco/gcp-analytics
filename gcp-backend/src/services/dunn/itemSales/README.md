# Dunn Item Sales source contract

## Beta release and access

The application releases Dunn Item Sales in the Beta area for all standard users with Dunn analytics access. These users can edit the shared groups; this release does not add an administrator-only or email-allowlist restriction. Each search and export rechecks the user's authorized stores. DBAC reporting profiles do not receive access.

Apply `0069_dunn_item_sales_groups.sql` for shared groups and append-only history, and verify `0068_item_catalog.sql` plus a completed Dunn catalogue publication before deploying the API. The groups migration was renamed from the unreleased `0066_dunn_item_sales_groups.sql` to avoid the existing invoice migration numbered 0066; its database objects are unchanged. The production application deployment does not apply SQL migrations automatically.

Rusty Item Sales is not registered in the API for this release. Other Rusty routes and the existing shared catalogue publisher remain unchanged. No Rusty group migration or materializer deployment is required.

`npm run test:item-sales` verifies the real HTTP route registrations and current-user authorization with isolated data-source fixtures, alongside group transactions, catalogue search and CSV calculation tests. CI and the production build gate both run this suite. The live Athena fixture remains opt-in and is not needed by CI.

## Quantities and source coverage

- Business-date × authorized store number × selected POS ID/exact name. Saved display names are not fuzzy matching rules. Empty source-name lists mean a pending, unverified product and cannot act as an ID-only wildcard.
- This first source supports the modern Plum window, January 19, 2026 onward. Grouping old/new pilot IDs does not merge their sales. The observed catalog captures its configured publication window within this source.
- Reuses `buildDunnLatestSourceCtes`: choose the latest whole check, then its exact source-file items. The check's current status controls inclusion, so later cancellations do not resurrect a previously closed version. Source partition scans extend through the extraction date to catch late corrections.
- Physical line identity includes store, business day, check, order, timeslip and JN. Collapse identical copies and suppress only exact zero-JN shadows; conflicting records or unkeyed lines make the store-day unavailable. Keep signed/fractional quantities and genuine zero-dollar sales on non-refund checks.
- Net item sales is source extended amount minus item and allocated ticket discounts; it is not multiplied by quantity again. Selected modifier/child lines retain their own recorded units/revenue and are not added onto a selected parent. There is no invented combo allocation.
- Explicit refund checks (`isRefund: true` or case-insensitive, trimmed `orderType: "Refund"`) contribute zero units to quantity sold, including their selected modifier/child lines. Their item amounts, coverage and quality checks remain intact. Refunds are not inferred from a negative amount, a zero-dollar item or a missing payment. This matches the observed Altametrics Total # Sold metric; it is not net units after returns.
- Voids in the raw check explicitly identify `itemID`, `qty`/`quantity` and `amount`. Aggregate physical lines by check and selected item, then subtract that item’s recorded void quantity and amount once. Identified voids for unrelated items do not change the selected item. Explicit refunds contribute zero quantity even when a void is also recorded; existing amount adjustment and unresolved-adjustment checks still apply.
- Void attribution is unresolved when the item has multiple exact source names on that receipt, the void is malformed/has no item ID, amounts or quantities do not fit, the sold quantity is already negative, or discounts make the void’s net value ambiguous. Check-level comps also remain unresolved until their allocation is established. Affected daily item totals have blank quantity/sales and `unresolved_adjustment`; no invented allocation is used.
- Zeros require independent daily store totals, complete item-check presence within the received latest closed checks (an explicitly empty `items: []` check with zero gross and net is also accounted for), no physical-key conflict, and received check count at least as large as reported daily transactions. Independent zero-transaction/zero-sales store totals allow a zero without receipt rows. This detects obvious feed gaps; it is not a certification against every possible upstream omission.
- Missing totals, incomplete item feeds, unresolved adjustments, unverified IDs and future dates remain distinct statuses with blank numerical values. No silent partial-success or truncation.
- Query execution ID and bytes scanned are returned for diagnostics. Date/item/store/output limits and a 240 KB generated-query limit bound work; source access is scoped inside SQL and the controller must validate stores against current authorization on every request.

## Live validation

A read-only eight-store test for October 26–28, 2026 with eight observed muffin IDs produced 192 available store/day/item rows. Two legitimately empty zero-dollar void receipts were recognized as covered. Selected Blueberry Muffin voids reduced 5/$19.45 to 4/$15.56; a GF English Muffin void reduced 3/$5.07 to 2/$3.38. An unrelated espresso void left Double Chocolate Muffin at 3/$10.47. The query scanned about 384 MB. Eleven synthetic cases using the actual adjustment SQL passed in Athena (zero source bytes scanned), including selected/unrelated voids, free items, signed source lines, ambiguous names, invalid quantities, missing IDs and discounts.

The November 4 refund correction was checked through the local CSV API for October 26–30 across stores 186, 199, 238 and 253: all 12,100 daily rows retained their amounts, identities and availability statuses; 10 quantity values changed. Five previously overstated product/store totals now match Altametrics. Of 835 common-code totals, 827 match, one source-receipt discrepancy remains, and seven totals remain incomplete because of unresolved adjustments. The inconsistent receipt and modifier mappings are separate outstanding issues.

`refunds.integration.test.ts` exercises the generated export query against inline Athena fixtures, with no source-table scans. It is opt-in: with the usual Athena reader configuration, run `RUN_DUNN_ITEM_SALES_ATHENA_TESTS=true node --import tsx --test src/services/dunn/itemSales/refunds.integration.test.ts`. The ordinary test suite skips this network check.

## Item search catalog

Search and pasted-ID lookup read the shared PostgreSQL observed catalog after `0068_item_catalog.sql` and initial publication. The controller checks current permissions; database search filters selected authorized stores before aggregating exact ID/name pairs and their dates/counts. It returns at most 200 results and reports truncation. CSV exports still query Athena.

See the [catalog schema and publisher contract](../../itemCatalog/README.md) for incremental corrections, atomic publication, pending retries, readiness and rollout. An uninitialized catalog returns 503; a failed later refresh preserves the last good catalog. Search does not fall back to Athena or JSON.

The legacy JSON assets and refresh scripts were removed after comparison: all 41,446 baseline store/item/name identities matched. Four last-seen dates advanced with independently verified source arrivals after the old snapshot; no identities were lost or added within the baseline window. See the shared catalog verification notes. Saved groups are never rewritten by catalog refreshes.
