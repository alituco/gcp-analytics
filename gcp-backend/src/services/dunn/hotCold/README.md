# Dunn hot/cold analysis

This folder owns the non-database business logic for the Dunn beverage
temperature analysis.

- `analysis.service.ts` orchestrates refreshes and builds API responses.
- `sourceQuery.service.ts` defines the bounded Athena source extraction.
- `snapshot.service.ts` stores and validates reusable, rules-independent source files.
- `classifier.service.ts` applies exact item rules and temperature modifiers locally.
- `modifiers.ts` contains recognized hot/cold modifier names and known non-beverages.
- `reviewedRules.ts` contains the explicitly reviewed rule overrides.
- `scheduler.service.ts` runs the weekly six-week correction window.

Database reads and atomic publication stay in
`src/repositories/dunnHotCold.repo.ts`. One-time imports and historical
backfills stay in `src/scripts/` so they are not part of request handling.
