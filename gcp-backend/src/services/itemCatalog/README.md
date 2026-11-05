# Observed item catalog

Dunn and Rusty item searches read PostgreSQL through `itemCatalog.service.ts` and `repositories/itemCatalog.repo.ts`. CSV exports still query their existing Athena sources. The catalog stores observed identities and dates, not item sales, receipts or customers.

## Schema and publisher contract

Apply `src/migrations/0068_item_catalog.sql` before enabling database search. It creates three tables in `serving`:

- `item_catalog`: stable identity for `(brand_key, store_id, pos_item_id, exact_name)`, with `first_seen`, `last_seen`, `observed_days` and `updated_at`. `store_id` is the internal `public.stores.id`; the composite foreign key enforces the brand/store pairing. IDs and exact names retain case and whitespace. A zero-observation identity has null first/last dates and is hidden from search.
- `item_catalog_observations`: one presence row per `(catalog_id, business_date)`. Replacing complete processed dates allows corrections to remove aliases or move first/last dates backward. Upserting only minimum/maximum dates would retain stale observations.
- `item_catalog_sync_state`: one row per brand. `revision` and `pending_dates` track durable work; the JSON object maps each ISO business date to its newest requested revision. Publication metadata is `window_start`, `window_end` and `last_success_at`; `last_attempt_at`, `last_error` and `updated_at` describe attempts.

The publisher registers work under a state-row lock. After successfully querying a bounded window, it takes that lock again and publishes only dates whose pending revisions still match its extraction. Complete store-day scopes replace their presence rows, including an empty complete scope. Incomplete source scopes add valid observed identities while preserving earlier observations; they cannot remove them. The same transaction recomputes affected summaries, clears only successfully processed revisions, and advances publication metadata. Newer arrivals and failed queries remain pending for an existing scheduled producer to retry.

Register the entire initial desired window before processing bounded bootstrap chunks. Keep `last_success_at` null until all bootstrap dates have been successfully queried. Historical source incompleteness does not block catalog readiness: the catalog records observed identities, while financial CSV completeness remains independently enforced. An initialized catalog continues serving its last good publication while pending work exists or a later attempt fails. Its published `window_end` must not advance merely because a future date was queued. This is an atomic current catalog, not an archive of historical catalog versions.

The migration also creates `pg_trgm` when absent, partial GIN indexes for lowercased names/IDs, and a date index for presence replacement/expiry. No login, database grant, AWS policy or schedule changes are included in this migration. The application requires read access; publisher credentials require the corresponding catalog/state DML and identity-sequence access.

## API behavior

Existing controllers recheck brand/capability/store access on every request. The repository maps the authorized external store numbers to internal store IDs and filters those stores **before** combining exact POS ID/name pairs. Dates and `storeCount` therefore describe only selected authorized stores.

Search keeps the existing union of exact pasted IDs and case-insensitive literal substrings. `%`, `_` and backslash are escaped; user input never becomes SQL syntax. Distinct exact names for the same POS ID remain distinct results. One SQL statement reads publication metadata and results from the same database snapshot.

The query retrieves at most 201 grouped matches, returns 200, and sets `truncated` for the extra match. Results use descending last-seen date, then case-folded name, exact name and item ID as deterministic database ordering. `availableThrough` is the published window end when the selected stores have observations, even if a particular search finds no matches.

Missing migration or an uninitialized brand returns HTTP 503 with `catalog_unavailable`, rather than a misleading empty catalog. Successfully initialized stores with no observations return an empty result. There is no automatic JSON or Athena fallback. The former JSON assets, loading helpers and manual JSON refresh scripts were removed after baseline comparison. PostgreSQL is the only request-time catalog source.

## Verification and rollout

Focused tests cover parameterization, wildcard escaping, unchanged names, limits, unavailable states, input validation and controller 503 responses. Preview PostgreSQL integration additionally verifies cross-brand/store isolation, aggregation, Unicode matching, correction/removal and the composite foreign key, with fixture writes rolled back.

Apply the migration, complete the initial publication, verify source/catalog parity, then switch/restart the API. Saved groups and their audit histories are unaffected. A failed later refresh must leave the prior catalog queryable and its failed dates pending.

## Baseline comparison on November 3, 2026

The published database retained every baseline store/POS-ID/exact-name identity: 41,446 Dunn records across 43 stores and 32,798 Rusty records across 28 stores, with zero missing or extra identities when compared within the original snapshot windows. Rusty first/last dates matched exactly. Four Dunn last-seen dates advanced because records arrived after the October 30 JSON snapshot: store 144 IDs 2969/4141, and store 152 IDs 2995/3423. A bounded Athena lineage query verified each against its winning closed receipt and exact source file; these are fresher observations, not identical legacy metadata.

Both publications had zero pending dates and extended through November 2. Current full-window counts were 41,580 Dunn records and 32,855 Rusty records. Warm repository searches took 60–168 ms across broad, substring and exact-ID checks; these measurements exclude HTTP authentication and cold compute startup. Financial CSV source calculations were not changed.
