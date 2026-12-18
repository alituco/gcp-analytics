# Plum Scraping: Mac Launch Guide

This guide is for launching your DigitalOcean/EC2 VM desktop from macOS and running the Plum scraping flow.

## What this assumes

- VM already has VNC server configured for user `opsgui`.
- Scraper repo exists on VM.
- You can SSH to the VM as `root`.

## Quick launch from Mac

1. Start SSH tunnel to VNC (keep this terminal open):

```bash
ssh -N -L 5901:127.0.0.1:5901 root@147.182.185.158
```

2. Open macOS Screen Sharing through that tunnel:

```bash
open "vnc://127.0.0.1:5901"
```

3. Enter your VNC password when prompted.

You should now see the VM desktop.

## Run the Plum session + fetch on the VM

Open a terminal inside the VM desktop, then:

```bash
cd ~/gcp_analytics
python3 -m venv .venv
source .venv/bin/activate
pip install -r plum_scraping/requirements.txt
```

Capture session cookies/headers:

```bash
python plum_scraping/scripts/plumpos_get_session_chrome.py --headful --org rusty --host gcpu2.plumpos.com
```

Run daily fetch:

```bash
python plum_scraping/scripts/fetch_daily_sales.py --busi-date 03/01/2026 --all-from-store-mapping
```

Run daily labor fetch:

```bash
python plum_scraping/scripts/fetch_daily_labor.py --busi-date 03/01/2026 --all-from-store-mapping
```

Expected output:

- `plum_scraping/data/<MM-DD-YYYY>/onefile.csv`

## Reconnect later

On Mac, repeat only:

```bash
ssh -N -L 5901:127.0.0.1:5901 root@<VM_IP>
open "vnc://127.0.0.1:5901"
```

## Useful VM commands

Check VNC server:

```bash
sudo -u opsgui vncserver -list
```

Start VNC server if needed:

```bash
sudo -u opsgui vncserver :1 -localhost yes -geometry 1470x900 -depth 24
```

Stop VNC server:

```bash
sudo -u opsgui vncserver -kill :1
```

## Troubleshooting

- If Mac cannot connect, verify tunnel terminal is still running.
- If VNC desktop is blank, restart VNC server on VM:

```bash
sudo -u opsgui vncserver -kill :1
sudo -u opsgui vncserver :1 -localhost yes -geometry 1470x900 -depth 24
```

- If fetch fails auth, rerun `plumpos_get_session_chrome.py --headful` to refresh cookies.

## Host Service (for frontend button flow)

This starts a small local API on the VM host that runs the session helper and returns cookies JSON.

```bash
cd ~/gcp_analytics
source .venv/bin/activate
export PLUM_HOST_SERVICE_BIND=127.0.0.1
export PLUM_HOST_SERVICE_PORT=8787
python plum_scraping/scripts/rusty_plum_host_service.py
```

Endpoint:

- `POST /rusty_plum_daily_sales_report`
- `POST /rusty_plum_daily_flash_report`
- `POST /rusty_plum_daily_labor_report`
- `POST /toast_daily_metrics`
- Returns `cookies`, `headers`, and `rawCookiesText` for debugging

## MOOYAH daily sales

In **Plum Ingestion Settings**, select **MOOYAH**, choose a business date and
click **Run Manual Ingestion**. Each run asks Plum for the restaurants visible
in the MOOYAH POS Dashboard and fetches their sales for the selected date.
The same discovery runs for scheduled sales. Both scheduling switches can stay
off for manual runs.

The dashboard sends `POST /mooyah_plum_daily_sales_report` with
`all_stores: true`, the business date and the lookback window. Set
`MOOYAH_PLUM_USERNAME` and `MOOYAH_PLUM_PASSWORD` on the host for
unattended sign-in. The browser keeps the MOOYAH profile and session separate
from the other brands. On the first local run, you can also sign in through
the Chrome window the host opens. Run history shows store results and any
issues reported during discovery or sales collection.

Each MOOYAH run also requests the native Plum dashboard hourly report for every
restaurant discovered in Plum. Before rollout, apply any missing migrations
`0088` through `0098` in order, then deploy the host scraper, backend and
frontend together. Daily Sales and recipe pricing use the MOOYAH stores
included in Daily Reports. Weekly and Hourly Sales can include any MOOYAH
store evidenced by Plum sales or dated ingestion results. The
franchisee rollout covers Gala stores 204 (Alliance),
351 (Hollyhock), 353 (Dallas Fort Worth) and 356 (Rockwall). Access Management
controls module approvals and user grants separately. Both remain off for new
franchisee accounts until an administrator enables them.

Dashboard360 stores the returned site, business date, hour indices, signed net
sales and checks independently from the daily cash totals. An explicitly reported zero
is preserved. Absent bins and days remain unavailable. Each newer result replaces
that store’s complete histogram. If an hourly request fails, Ingestion Settings shows a partial run and lists
the affected store and date. Successful reports are retained. MOOYAH Daypart
Sales uses Rusty Taco’s time windows and the native hourly report. The Daily
Sales revenue-center cards use the named centers in Plum’s weekly cash report.

### Backfill historical Daily, Weekly and Hourly Sales

From `gcp-backend`, run `npm run backfill:mooyah-daily-sales -- --from YYYY-MM-DD --to YYYY-MM-DD`
to list missing daily and hourly store-days for the MOOYAH reporting roster. Add
`--probe` to read the authenticated Plum reports without database writes or
`--apply` to save the observations. Both fetch and writes use the approved store
roster. The host subset mapping must contain those store numbers. An explicitly dated cash rollup with all four measures equal to zero is saved as
a zero-sales day. A missing rollup leaves the date unavailable. Every explicitly returned native hour, including zero or signed sales, is
stored as reported. A store-day can have hourly data independently of its daily row.

Add `--hourly-only` to fill hourly gaps across all restaurants in the Plum roster without
changing daily sales. The hourly-only default is seven days per window.

Add `--revenue-centers-only` to fill missing channel breakdowns for Plum store-days
with recorded activity. This mode uses seven-day windows by default. A breakdown is
saved when the dated weekly cash report agrees with the stored daily sales and checks.
Existing daily sales and channel breakdowns are preserved.

The command processes date windows sequentially at lower queue priority. The daily and hourly default together
is 28 days per window, with `--window-days 1..35` and optional `--max-windows N`.
A capped run returns `nextFrom` to continue. Repeating an interval skips complete
days and retries missing daily or hourly observations.

## Toast sales for Rusty Taco

Both stores use Rusty's existing ingestion schedule and host queue. Each store
has its own browser, login and verification state. The host accepts only the
following store keys.

| Store | Host environment variables | Default Chrome profile |
| --- | --- | --- |
| 3959 Dulles IAD | `TOAST_EMAIL`, `TOAST_PASSWORD` | `~/chrome-profiles/toast` |
| 3973 Dulles 2 | `TOAST_3973_EMAIL`, `TOAST_3973_PASSWORD` | `~/chrome-profiles/toast-3973` |

`TOAST_CHROME_PROFILE_DIR` sets the base path. The second worker appends
`-3973` to that path. Pass the base path when using `--profile-dir` and set
`--store-key` explicitly. Only #3959 supports the legacy lowercase credential
names and the `TOAST_REPORT_LOCATION_TOKEN` fallback. Keep login values in the
host service's protected environment. Never place them in the reporting file.

If verification is required, use VNC to complete it in the affected store's
existing browser, then retry. Opening another Chrome with the same profile will
conflict with the live worker. Check `toastBrowsers` in the host health response
and the store outcomes in the Toast run-step metadata. A login failure blocks
further requests for that store during the run. The other store can continue.

Toast may also offer optional WebAuthn enrollment after password login. The
scraper selects `Remind me later` for its dedicated profile and continues
without changing the account's MFA configuration.

The worker opens Toast's one-day Sales Summary page and captures the dynamic
report request created by the page. The structured result provides the daily
transaction count, net sales, gross sales, tax, discounts, refunds, tips,
guests, item counts, hourly trends, and report breakdown sections. Raw
responses remain in `toast_ingestion_responses`; normalized daily, hourly, and
breakdown data is stored in Toast-specific tables.

Complete Toast daily rows are selected into
`pos_daily_store_sales_canonical` according to `pos_store_source_periods`.
Plum rows are selected into the same canonical table from the existing Plum
source table. The Rusty daily report reads the canonical table and therefore
uses the configured source for each store and business date while retaining
source lineage.

Rusty hourly reporting reads Toast hourly rows during each store's Toast
source period. #3959 retains its prior Plum history through August 10, 2026.

### Enabling Dulles 2

1. Verify Toast's selected restaurant is Dulles (E) and confirm the first
   trading day. The earliest observed sales are November 10, 2026. The
   scheduler skips earlier dates for #3973.
2. The confirmed owner of **Dulles 2 (#3973)** is **Aero Taco LLC**.
   The original Dulles IAD (#3959) stays with Affinity LLC.
   Setup creates Aero Taco LLC if absent and reuses an exact active match.
   It stops on a conflicting store or ambiguous franchisee. Review existing
   franchisee access before applying since ownership can confer visibility
   even while a store is inactive.
3. Provide a private `reporting.json` outside source control. It contains
   `storeKey`, `displayName`, `firstSale` (YYYY-MM-DD), `timezone`
   (`America/New_York`), `restaurantGuid`, `managementSetGuid`,
   `restaurantSetGuid`, `reportGroupId` and `reportLocationToken` as strings
   from the verified location. From `gcp-backend`, check the target database
   and run `npx tsx src/scripts/configure_toast_store.ts /private/path/reporting.json`
   for a read-only preview. Check the store and owner before repeating
   with `--apply` during the approved rollout.
   Setup inserts any missing franchisee and store, the reporting configuration,
   dated Toast route and labor availability in one transaction. A new store
   starts inactive and outside comparable sales. Setup does not create user
   accounts, copy invoice settings, or change report recipients.
4. Validate both locations on closed days before enabling scheduling. Use a
   separate database for testing. The application's ingestion dry run writes
   data and can send alerts. Verify hourly totals against daily sales and order
   counts, including a replay and a simulated failure of one account.
5. When ready for reporting, activate the directory entry and include #3973
   in Rusty's `plum_daily_sales` selection. **This also affects scheduled
   report emails.** Check both stores on the next run. Verify historical
   coverage separately since the daily lookback is limited. The worker
   receives at most seven days per batch from the backend.

For a local staging test, start the host service and backend in separate
terminals after stopping any normal backend already using port 4000:

```bash
cd plum_scraping
TOAST_CHROME_PROFILE_DIR=../scratch/toast/chrome-profile-staging \
  ../.venv/bin/python scripts/rusty_plum_host_service.py
```

```bash
cd gcp-backend
npm run dev:staging
```

`dev:staging` uses the ignored `.env.staging` PG fields and refuses to start if
any scheduler is enabled. The host reads the ignored Toast login credentials
from `scratch/toast/login/.env` when they are not already in its environment.

## CI/CD Hosting

`prod` deploys now also sync and install the host service using:

- `plum_scraping/deploy/install_rusty_plum_host.sh`
- `plum_scraping/deploy/rusty-plum-host.service`

After deploy, verify on VPS:

```bash
systemctl status rusty-plum-host.service --no-pager
journalctl -u rusty-plum-host.service -n 200 --no-pager
```

## Historical Backfill (cshMain NDJSON)

`backfill_daily_cshmain.py` fetches the full `cshMain` object for every mapped Rusty store for a range of dates and writes one NDJSON row per store-day attempt (successes **and** failures).

### One-shot full backfill

Covers 2025-01-01 → yesterday (America/Phoenix) for all stores in `plum_store_mapping.json`:

```bash
cd ~/gcp_analytics
source .venv/bin/activate
python plum_scraping/scripts/backfill_daily_cshmain.py
```

### Custom date range / subset of stores

```bash
python plum_scraping/scripts/backfill_daily_cshmain.py \
    --start-date 2025-06-01 --end-date 2025-06-30 \
    --stores 2621,5522
```

### Resume an interrupted run

If the script is interrupted, re-run with `--resume` to pick up where it left off (uses the latest checkpoint file):

```bash
python plum_scraping/scripts/backfill_daily_cshmain.py --resume
```

### Smoke test (one store, a few days)

```bash
python plum_scraping/scripts/backfill_daily_cshmain.py \
    --stores 2621 --start-date 2025-01-01 --end-date 2025-01-03 \
    --max-rows 3 --debug
```

### Output files

All output goes to `plum_scraping/data/backfill/`:

| File | Purpose |
|------|---------|
| `<run_id>.ndjson` | One JSON line per store-day attempt |
| `<run_id>.summary.json` | Run totals (success/fail counts, error breakdown) |
| `<run_id>.checkpoint.json` | Completed keys for `--resume` |

### Example NDJSON row (success)

```json
{
  "run_id": "20260315T010000Z_a1b2c3d4",
  "scraped_at_utc": "2026-03-15T01:00:05Z",
  "busi_date": "2025-06-15",
  "ssPK": 2621,
  "store_id": "000536",
  "org": "Corporate",
  "host_used": "gcpu2.plumpos.com",
  "url_used": "https://gcpu2.plumpos.com/hwot007/rest/auth/ajax/EOSiteCSGroup_weeklyCashReportData",
  "action_id": "EOSiteCSGroup_weeklyCashReportData",
  "status_code": 200,
  "cshMain": { "busiDate": "06/15/2025", "sales": 85432, "netSales": 79210, "grossSales": 85432, "taxes": 6222, "transCount": 312 },
  "sales": 854.32,
  "netSales": 792.10,
  "grossSales": 854.32,
  "taxes": 62.22,
  "transCount": 312,
  "error_type": null,
  "error_detail": null
}
```

### Example NDJSON row (failure)

```json
{
  "run_id": "20260315T010000Z_a1b2c3d4",
  "scraped_at_utc": "2026-03-15T01:05:12Z",
  "busi_date": "2025-01-01",
  "ssPK": 5631,
  "store_id": "003855",
  "org": "Dia De Los Tacos LLC",
  "host_used": "gcpu2.plumpos.com",
  "url_used": "https://gcpu2.plumpos.com/hwot007/rest/auth/ajax/EOSiteCSGroup_weeklyCashReportData",
  "action_id": "EOSiteCSGroup_weeklyCashReportData",
  "status_code": 200,
  "cshMain": null,
  "sales": null,
  "netSales": null,
  "grossSales": null,
  "taxes": null,
  "transCount": null,
  "error_type": "no_matching_day",
  "error_detail": "Response keys: ['responseResult']"
}
```

### Expected runtime

- ~0.5–1 s per store-day (sequential, polite delay).
- 34 stores × 440 days ≈ ~15 000 requests → roughly **3–5 hours** for the full range.
- Progress is logged every 50 rows with ETA.

### Known failure modes

| error_type | Meaning | Remedy |
|------------|---------|--------|
| `auth_401` | Session expired mid-run | Script auto-refreshes once; if it recurs, re-run session helper manually then `--resume` |
| `no_matching_day` | Plum returned data but the requested date wasn't in it | Store may not have been open that day; row is kept for audit |
| `no_cshMain_in_day` | Day object exists but has no `cshMain` key | Rare response shape; row kept for investigation |
| `json_parse_error` | Response wasn't valid JSON | Transient server issue; `--resume` will retry |
| `request_exception` | Network timeout / connection error | Retried automatically; persistent failures kept in output |

### CLI flags reference

| Flag | Default | Description |
|------|---------|-------------|
| `--start-date` | `2025-01-01` | Start of date range (YYYY-MM-DD) |
| `--end-date` | yesterday (Phoenix) | End of date range (YYYY-MM-DD) |
| `--timezone` | `America/Phoenix` | Timezone for yesterday calculation |
| `--all-from-store-mapping` | `true` | Use all stores from mapping |
| `--stores` | all | Comma-separated ssPK subset |
| `--store-mapping-file` | `data/plum_store_mapping.json` | Mapping file path |
| `--out-file` | auto (`data/backfill/<run_id>.ndjson`) | Custom output path |
| `--resume` | `false` | Continue from latest checkpoint |
| `--max-rows` | unlimited | Cap total attempts (testing) |
| `--debug` | `false` | Verbose per-row logging |

## Backend Plum Backfill (Sales + Labor)

After deploying the updated backend + host-service, you can backfill all dates
using one command from `gcp-backend`. This uses the same ingestion executor as
the UI manual-ingestion button and now ingests both `plum_daily_store_sales`
and `plum_daily_store_labor`.

```bash
cd gcp-backend
npm run backfill:plum -- --start-date 2025-01-01 --end-date 2026-04-01
```

Notes:

- By default, dates with an already-`succeeded` run are skipped.
- Use `--force` to re-run dates.
- Use `--dry-run` to preview actions.

### Dulles account verification during rollout

The production deploy can provision the second account from temporary
`TOAST_3973_EMAIL` and `TOAST_3973_PASSWORD` Actions secrets. Supply both
only for provisioning. The installer reads them on stdin, refuses a
conflicting account, and persists the pair in the root-only service
environment. Subsequent deployments preserve this pair without requiring
Actions secrets. Remove the temporary secrets after host provisioning.

On that deployment the backend runs `node dist/scripts/verify_toast_accounts.js`
against the latest common completed trading day in PostgreSQL. Prepare
the inactive store and history first. The check requests both locations
separately, checks scope, day totals and every hour, and writes no sales or
emails. An optional YYYY-MM-DD argument selects a specific completed day.
A failure in this final step leaves the deployment in place. Keep the new
store out of the scheduled list until the check succeeds.
