# Item search catalogue in the existing serving sync

This package extends `rusty_serving_sync_neondb` in account 377790490017, region `us-west-1`, to maintain the observed POS catalogue for both Rusty Taco and Dunn Brothers. It reuses the existing Lambda, IAM role, Athena workgroup/result configuration, bundled PostgreSQL driver, DATABASE_URL and schedule. No new Lambda, IAM policy, secret or schedule is required.

`lambda_function.py` preserves the existing sales serving implementation and runs catalogue maintenance after its successful commit. A catalogue-only event skips sales refresh. Source sales queries, their writes, and CSV calculations remain unchanged. A preservation test pins the original source digest.

## Data flow

The worker queries only Raw/Bronze sources already authorized to the serving role. It stores exact brand/store/POS-ID/name identities in `serving.item_catalog`, daily presence in `serving.item_catalog_observations`, and pending date revisions/publication state in `serving.item_catalog_sync_state`. No receipt/customer records or sales amounts are copied into this catalogue.

Apply migration 0068 before running the worker. Search filters authorized store numbers before aggregating names. Item IDs and exact source names remain distinct; lowercasing is only for indexed search. Unseeded brands return an explicit catalogue-unavailable response instead of a misleading empty menu.

Each catalogue refresh registers its dates durably and processes bounded windows. Source-ready store/days replace their observations, including confirmed empty scopes, then affected first/last dates and counts are recomputed. Publication and clearing the corresponding pending revisions occur in one transaction. Incomplete scopes retain old observations and can add valid observed names; only complete scopes can delete/replace observations. Successfully inspected dates leave the pending queue even when some receipts are incomplete, so historical feed gaps cannot block current updates. Query/transaction failures retain pending work and coverage warnings are reported separately. Overlapping requests cannot erase a newer pending revision. Existing scheduled invocations retry pending work; there is no database polling worker.

## Scope and schedule

Normal invocations request the last 35 completed business dates for each brand. Catalogue-only backfill accepts an explicit window up to 366 days. Rusty's catalogue starts October 31, 2025; Dunn starts January 19, 2026. These catalogue dates are distinct from the full historical date range available to CSV exports. The source query layer documents/guards historical repair cases rather than reading unauthorized Silver dependencies.

The existing serving schedule is preserved. Catalogue freshness follows completed warehouse processing and that serving run, not every individual arriving webhook. Queries and result pages stop before the Lambda deadline, and each failed brand can retry independently. No email sends or new schedules are added.

Catalogue database connections use a 30-second socket timeout, longer than the publisher's maximum 20-second PostgreSQL statement deadline. This lets the server complete or cancel publication work before the client abandons the connection. Rollback and close failures on a broken socket are logged without replacing the original extraction/publication error; pending dates remain durable and error recording uses a fresh connection. Window-failure logs contain only brand, dates and the exception class, never driver messages or credentials. A failed attempt continues serving the last successful publication.

## Deployment and rollback

1. Run Python tests and backend catalogue tests/typecheck.
2. Apply 0068 on an isolated Neon preview branch and test source parity, search, corrections, concurrent requests and failed refreshes.
3. Apply the same additive migration to the existing serving database, using its existing connection and owner privileges.
4. Backfill and validate the catalogue. To reuse that audited preview data without rescanning Athena, run `python3 bootstrap_copy.py --profile dev` for read-only checks, then add `--apply` to atomically copy into the pristine production tables. The helper checks store mappings, aggregate consistency and exact CSV checksums; it refuses initialized targets or pending/failed source work. Local pg8000 and authenticated Neon/AWS CLIs are required. It never prints credentials and removes its protected temporary files. Then deploy code with `python3 deploy.py --apply`. The script checks account/region and the expected current code hash, patches the existing ZIP while preserving its bundled dependencies, saves a protected original ZIP, and confirms all Lambda configuration remains unchanged. Without `--apply`, it performs an AWS code-update dry run.
5. Invoke a bounded catalogue-only update under the actual execution role and verify publication. Enable database-backed application search only after successful publication.

Rollback: restore the protected `before.zip` to this same function using the current revision ID. This restores the previous serving implementation without changing its configuration, role or schedule. Catalogue tables are additive and can remain in place. Revert the application search adapter only if required; preserve saved groups/history.

Example catalogue-only event:

```json
{
  "catalogOnly": true,
  "catalogBrand": "dunn_brothers",
  "catalogStartDate": "2026-10-28",
  "catalogEndDate": "2026-10-28",
  "catalogChunkDays": 1
}
```

Never put connection strings or credentials into invocation events. Production uses only the existing function's DATABASE_URL.

## Validation and cost

```sh
python3 -m unittest discover -s tests -v
python3 -m py_compile lambda_function.py catalog_runtime.py catalog_sync.py catalog_queries.py deploy.py
```

Athena costs occur at sync time, not on each search. Initial catalogue load scans more history; routine refresh is bounded. Daily presence storage is larger than the aggregate catalogue but far smaller than receipt-level data. Query IDs/scanned bytes and publication counts are logged to the existing log group. Database lookup/caching remains request-driven and introduces no idle keepalive polling.

## Rollout validation — November 3, 2026

Migration 0068 and the initial catalogue were applied to preview and production. The validated copy contains 41,580 Dunn and 32,855 Rusty store/item/name identities across 71 stores, with observations through November 2. All 41,446 Dunn and 32,798 Rusty identities from the previous files are present. Rusty date spans match exactly. Four Dunn last-seen dates advanced because the matching receipts arrived October 31/November 1, after its October 30 snapshot was generated.

All 52 Python tests passed, including 17 PostgreSQL integration tests. The backend passed 73 remaining tests, typecheck, lint and formatting after obsolete snapshot code was removed. HTTP checks through the local frontend verified database results, store/brand authorization, invalid IDs and literal wildcard searches. Sampled warm repository lookups took 59–168 ms; this is an observed sample, not a latency guarantee.

The existing Lambda was updated with code SHA256 `l0FrjiZ70Me2HCaCXUUWYtI9Rm3qbDS+XNTQpghNrTU=`. Its role, environment, dependencies, memory, timeout and daily 10:00 America/Phoenix schedule were preserved. A production one-day refresh succeeded for both brands in 44.2 seconds, using 106 MB of the existing 128 MB. CloudWatch and a fresh PostgreSQL read then confirmed the full 35-day refresh completed for both brands in 396.2 seconds, using 106 MB, with no pending work or recorded errors. The local synchronous CLI connection did not return after that completed run; it was stopped to prevent an unnecessary retry. Long manual checks can use asynchronous invocation plus logs/state verification. Further deployments require an explicitly reviewed `--expected-code-sha`; the deploy script intentionally defaults to the original package hash.

At the time of the November 3 catalogue rollout, application changes remained in the local preview worktree. The subsequent Dunn-only Beta release requires `0069_dunn_item_sales_groups.sql` for shared groups and history in addition to catalogue migration 0068; Rusty Item Sales remains disabled and does not require its group migration. The catalogue connection correction below uses the existing Lambda and schedule. The production catalogue is maintained by that AWS schedule; the isolated preview database remains a test snapshot.

## November 4 retry correction

The scheduled run published Rusty's catalogue, then Dunn extraction completed but publication exited with `OSError`, leaving its 35 dates pending and the last good catalogue available. The Lambda finished in 425.7 seconds, below its 900-second limit and within its 128 MB memory allocation. The deployed driver's 10-second socket timeout was shorter than the allowed 20-second SQL statement timeout. On an isolated production clone, an 11-second read-only query reproduced a client timeout followed by `OSError` during rollback; a 30-second socket timeout allowed both the query and rollback to finish.

The correction changes only catalogue connection/error handling, preserving source SQL, sales writes, IAM permissions, schedule and Lambda configuration. Regression tests cover failed cleanup, durable retry recording and committed publication; actual recovery must be checked through Lambda logs and `item_catalog_sync_state` after deployment. Do not treat the enclosing sales job's success as proof that both catalogues published.
