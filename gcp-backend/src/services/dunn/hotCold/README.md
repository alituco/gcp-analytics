# Dunn hot/cold analysis

This folder owns the non-database business logic for the Dunn beverage
temperature analysis.

- `analysis.service.ts` orchestrates refreshes and builds API responses.
- `sourceQuery.service.ts` defines the bounded Athena source extraction.
- `snapshot.service.ts` stores and validates reusable, rules-independent source files.
- `classifier.service.ts` applies exact item rules and temperature modifiers locally.
- `modifiers.ts` contains recognized hot/cold modifier names and known non-beverages.
- `reviewedRules.ts` contains the explicitly reviewed rule overrides.
- `scheduler.service.ts` runs daily at 06:00 America/Chicago, refreshing the current
  week through yesterday and the latest completed week. Tuesday additionally
  retains the existing six-completed-week late-correction sweep.

Database reads and atomic publication stay in
`src/repositories/dunnHotCold.repo.ts`. One-time imports and historical
backfills stay in `src/scripts/` so they are not part of request handling.

Current-week publications contain week-to-date quantities and sales through the
latest contiguous complete business day. They never include today. The existing
Dunn daily source completeness checks still apply to each covered day; a missing
day blocks all later days, and a Monday refresh does not invent a zero current
week. Failed refreshes retain the previous publication. Atomic publication also
rejects decreasing coverage or an older extraction for the same dates and rules.
API reads pin publication run IDs so a concurrent daily refresh cannot mix totals
with another publication's coverage labels. The scheduler retries
until its target business date has been published and skips completed work after
process restarts using the database publication time and coverage cutoff.

The scheduler checks on startup, then uses a local 30-second timer to notice the
06:00 Central boundary without querying PostgreSQL. Once all daily and correction
work is complete, it waits six hours before reconciling again; the next 06:00
boundary takes precedence. Healthy idle operation therefore makes about four
database checks per day per backend instance, plus startup checks, instead of
checking every five minutes. A newly published rule set is picked up on the next
reconciliation, or immediately through an explicit manual refresh.

Failed lookups, lock contention, failed refreshes, and incomplete publications
retry after 15 minutes. The wait starts after the attempt and lock release finish.
A successful refresh is followed by a publication-coverage check before taking
the six-hour pause: a partial WTD publication does not mean the scheduled target
is complete. Each completed attempt logs `scheduler idle` or `scheduler retry`
and its reconciliation deadline; no database calls are made to maintain that
local deadline. Other application traffic can still keep Neon active.

This scheduling change requires no migration or environment changes. Validate it
with `npm run test:dunn-hot-cold`, `npm run typecheck`, and `npm run build` from
`gcp-backend`. After release, verify the scheduler log state and compare compute
activity through Neon's management API, which does not wake the database. The
idle-scheduling change can be reverted independently while keeping the current
partial-publication readers and existing publications intact.

Publication metadata stores `dataThrough` and `isPartial` in the existing run
JSON column, so no migration is required. Legacy publications default to their
Sunday cutoff. API week options, selected weeks, and `weeklyTrend` expose these
fields; `sourceThrough` and period completeness use the actual covered date.
`weeklyTrend` contains real selected-store aggregates for the requested 4/8/12
calendar weeks; `availableWeeks` remains the full historical navigation list.
A WTD selection omits the prior-week comparison because weekly storage cannot
provide matching weekdays. Period view remains fiscal-period based.

Scheduled and manual refresh attempts extract a fresh source snapshot, including
same-day retries, to pick up late arrivals. Explicit historical backfill snapshots
remain reusable for mapping replays. Daily queries normally cover WTD plus one
completed week; Tuesday keeps the six-completed-week correction window. Any
unfinished Tuesday correction work remains due on later days after an outage. This
raises query frequency to daily while keeping most source ranges small. Each
unique runtime snapshot is removed after the attempt finishes, including failed
attempts; explicit and historical backfill snapshots remain on disk.

After the first partial publication, an older backend cannot safely read that
publication: it either rejects a current week or treats an ended partial week as
full. Disabling the scheduler alone does not make a code-only rollback safe.
Prefer a forward fix retaining partial-aware readers. Restoring older readers
requires a separately authorized recovery that restores known complete publication
pointers; do not silently discard WTD data or change production pointers.
