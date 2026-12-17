# Native Plum hourly sales

Rusty Taco and Dunn Brothers have independent jobs and tenant-specific sessions. The collector writes to `public.plum_hourly_reports`.
The `public.plum_hourly_sales` view expands each report into native business-hour
bins. It preserves signed cents, hours beyond midnight, explicit zeroes and check
counts. A missing response has no bins. The shared hourly dashboard reads these reports by store and business date.

## Dunn Brothers

Apply 0105 in one transaction after 0099 and 0100. Deploy the backend and
host together. The job starts disabled. Confirm two store-days on different
dates using the daily report and a read-only probe before setting the pilot
and enabling the job as below, using brand_key = 'dunn_brothers'. The CLI
accepts `--brand dunn_brothers` and defaults to `rusty_taco`.

Only active sales or checks on or after each store's verified Plum transition
are eligible. Every report must have consecutive hours from 0 through at
least 23 and balance to the Plum dashboard's signed sales header. Check
counts in native hours can differ from the header. Keep those differences.
Unusable reports retain the last good report or the original warehouse day.
The switches on Dunn hourly and daily control the hourly page and daily
daypart panel respectively. Daily and weekly totals have their own sources.

## Rusty Taco deployment and activation

1. Apply `src/migrations/0099_plum_hourly_sales.sql` before the production deploy.
   Reapplying the migration leaves the job settings intact. The new job starts off.
2. Deploy the backend and Plum host together. Check `/healthz` on the host for
   the hourly script and backend access to the new tables.
3. Set `pilot` on the job to at least two store/date pairs with independently
   confirmed matching totals. Set `extra_dates` for specific older holes only.
   Then enable the Rusty row. Example for the initial deployment follows.

```sql
UPDATE public.plum_hourly_jobs
SET pilot='[{"storeKey":"3858","businessDate":"2026-04-12"},
            {"storeKey":"3770","businessDate":"2026-12-14"}]',
    enabled=true, next_run_at=now()
WHERE brand_key='rusty_taco' AND verified_at IS NULL;
```

The first automatic batch must match both daily net cents and checks for every
pilot date. A mismatch publishes nothing and retries in an hour. A host failure
waits 30 minutes. Inspect the pilot before changing any comparison. Normal
historical reports may differ from daily totals and are stored as returned.

The existing Plum scheduler runs the collector after 04:30 in its configured
timezone, yielding to active jobs. The job processes up to 30 store-days per
batch. It uses canonical daily rows to determine eligibility even for closed
locations and skips days belonging to Toast. A day absent from that roster
becomes eligible when daily ingestion supplies it. The most recent three
completed days are refreshed daily. Missing or rejected reports retry on a
cooldown. If both daily and hourly sources have no data on a day older than
seven days, polling resumes only after a daily correction or manual refresh.
No incoming response can erase a previous good report on failure.

## Operations

Run from the backend directory against the intended environment.
Preview is read-only and does not contact Plum. Add `--probe` for one live
batch without database writes. Add `--apply` for a single manual batch, even
when the scheduled job is disabled. Add `--refresh` to include already stored
dates and bypass retry cooldowns. Manual batches do not release the pilot gate.

```sh
npm run backfill:plum-hourly -- --from 2026-04-12 --to 2026-12-14 --store 3858
```

Check the preview and outstanding errors together. A job with no work due
can still have missing reports waiting for a retry.

```sql
SELECT brand_key,enabled,verified_at,last_finished_at,last_status,next_run_at,lease_until
FROM public.plum_hourly_jobs;

SELECT last_error,count(*),count(hours) AS usable_reports,max(scraped_at)
FROM public.plum_hourly_reports WHERE brand_key='rusty_taco' GROUP BY last_error;
```

To stop scheduled collection after the current batch, set `enabled=false` on
the Rusty row in `public.plum_hourly_jobs`. Leave daily ingestion enabled.
The last valid report remains available. A crashed worker's lease expires in
45 minutes. Re-enabling resumes from the store-day checkpoints.
