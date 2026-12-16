import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { readParArchive } from "./par";

const release = {
  sha256: "15841b57ffb3c93d7a822de2d0379d64deabbfa432c9ff5336d7be650b750d5c",
  days: 33408,
  periods: 194,
  hours: 863,
  // Explicitly pin the existing directory matches. Do not publish a new
  // location just because a future store happens to use an old number.
  stores:
    "113 117 119 120 125 136 141 151 152 160 162 163 170 172 173 181 186 187 203 217 222 237 238 252 257 272 276 279 283 288 290 291 296 300 302 303 306 308 311 318 319 320 321 323 330 333 334 339 340".split(
      " ",
    ),
};

type ParTable = "par_period" | "par_daily" | "par_period_hour";
type SourceRow = { net_cents: number; gross_cents?: number };

// Let Postgres cast once, then compare every value including all keys.
// A replay is a pure comparison. Never upsert over an audited archive.
async function loadTable(
  db: Client,
  table: ParTable,
  rows: SourceRow[],
  insert: boolean,
) {
  const payload = JSON.stringify(
    rows.map(({ net_cents, gross_cents, ...rest }) => ({
      ...rest,
      net_sales_cents: net_cents,
      gross_sales_cents: gross_cents,
    })),
  );
  const dest = "sales_history." + table;
  await db.query(
    "CREATE TEMP TABLE incoming (LIKE " +
      dest +
      " INCLUDING CONSTRAINTS) ON COMMIT DROP",
  );
  await db.query(
    "INSERT INTO pg_temp.incoming SELECT * FROM jsonb_populate_recordset(NULL::" +
      dest +
      ",$1::jsonb)",
    [payload],
  );
  if (insert)
    await db.query("INSERT INTO " + dest + " SELECT * FROM pg_temp.incoming");
  const mismatch = await db.query(
    "SELECT EXISTS ((TABLE pg_temp.incoming EXCEPT ALL TABLE " +
      dest +
      ") UNION ALL (TABLE " +
      dest +
      " EXCEPT ALL TABLE pg_temp.incoming)) AS changed",
  );
  assert.equal(mismatch.rows[0].changed, false, table + " differs from source");
  await db.query("DROP TABLE pg_temp.incoming");
  console.log(table, rows.length, "rows verified");
}

async function verify(db: Client) {
  const review = await db.query(`
 SELECT disposition,count(*)::int AS days,count(DISTINCT store_number)::int AS stores,
        sum(net_sales_cents) AS cents,sum(trans_count) AS checks
 FROM sales_history.par_review GROUP BY 1 ORDER BY 1`);
  console.table(review.rows);
  const audit = await db.query(
    readFileSync(join(__dirname, "reconcile.sql"), "utf8"),
  );
  console.table(audit.rows);
  assert.deepEqual(
    audit.rows.map((r) => r.brand_key + "/" + r.grain).sort(),
    ["dunn_brothers", "mooyah", "rusty_taco"].flatMap((b) => [
      b + "/daily",
      b + "/hourly",
    ]),
  );
  assert(
    audit.rows.every(
      (r) =>
        Number(r.existing_rows) > 0 &&
        Number(r.unexpected) === 0 &&
        Number(r.duplicate_keys) === 0,
    ),
    "Source comparison failed",
  );
  const mooyah = audit.rows.find(
    (r) => r.brand_key === "mooyah" && r.grain === "daily",
  );
  assert.equal(
    Number(mooyah.par_added) + Number(mooyah.par_replaced),
    review.rows.find((r) => r.disposition === "included")?.days,
  );
  const controls = await db.query(
    readFileSync(join(__dirname, "control.sql"), "utf8"),
  );
  assert.deepEqual(
    controls.rows,
    [
      {
        bad_daily: 0,
        unknown_stores: 0,
        missing_metrics: 0,
        extra_schema_grants: 0,
      },
    ],
    "Daily gross or tax, hourly metrics, store identity or access checks failed",
  );
  return review.rows;
}

async function northborough(db: Client) {
  const state = await db.query(
    "SELECT to_regclass('sales_history.mooyah_plum_reports') IS NULL AS initial, to_regclass('sales_history.par_store_profiles') IS NOT NULL AS registered",
  );
  assert(
    state.rows[0].registered,
    "Register the PAR stores before applying their POS transition",
  );
  if (state.rows[0].initial) {
    await db.query(
      "CREATE TEMP TABLE prior_daily ON COMMIT DROP AS TABLE sales_history.sales_daily",
    );
    await db.query(
      readFileSync(
        join(
          __dirname,
          "../../migrations/0102_northborough_pos_transition.sql",
        ),
        "utf8",
      ),
    );
    const delta = await db.query(
      readFileSync(join(__dirname, "transition-delta.sql"), "utf8"),
    );
    console.table(delta.rows);
    assert.deepEqual(
      delta.rows,
      [{ removed: 5, added: 5, replacements: 5, checks_delta: 402 }],
      "Unexpected daily changes during PAR cutover",
    );
  }
  const check = await db.query(
    readFileSync(join(__dirname, "transition-control.sql"), "utf8"),
  );
  assert.deepEqual(
    check.rows,
    [{ matches_par: true, matches_plum: true, preserved: 5 }],
    "PAR or Plum cutover checks failed",
  );
  return state.rows[0].initial as boolean;
}

async function main() {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      apply: { type: "boolean" },
      verify: { type: "boolean" },
      "register-stores": { type: "boolean" },
      northborough: { type: "boolean" },
      branch: { type: "string" },
    },
  });
  const directory = flags["register-stores"];
  const transition = flags.northborough;
  assert(!(directory && transition), "Choose a single migration");
  const noFiles = flags.verify || directory || transition;
  assert(
    !(flags.verify && (flags.apply || directory || transition)),
    "--verify cannot be combined with a write mode",
  );
  assert(
    flags.branch && positionals.length === (noFiles ? 0 : 2),
    "Expected --branch <Neon branch ID> and --verify, [--apply] --register-stores or [--apply] --northborough or [--apply] <history dir> <current dir>",
  );
  const url = process.env.DATABASE_URL_UNPOOLED;
  assert(
    url && !new URL(url).hostname.includes("-pooler."),
    "A direct DATABASE_URL_UNPOOLED is required",
  );
  const archive = noFiles
    ? null
    : readParArchive(positionals[0], positionals[1]);
  if (archive) {
    for (const part of ["days", "periods", "hours"] as const)
      assert.equal(archive[part].length, release[part], part);
    assert.equal(
      createHash("sha256").update(JSON.stringify(archive)).digest("hex"),
      release.sha256,
      "Unrecognized PAR release",
    );
  }
  const db = new Client({
    connectionString: url,
    application_name: "sales-history-archive",
    connectionTimeoutMillis: 15000,
  });
  await db.connect();
  try {
    await db.query(
      "BEGIN ISOLATION LEVEL REPEATABLE READ" +
        (flags.verify ? " READ ONLY" : ""),
    );
    await db.query(
      "SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='180s'; SET LOCAL idle_in_transaction_session_timeout='60s'; SET LOCAL jit=off; SET LOCAL max_parallel_workers_per_gather=0",
    );
    const target = await db.query(
      "SELECT current_setting('neon.branch_id',true) AS branch, to_regnamespace('sales_history') IS NOT NULL AS installed",
    );
    assert.equal(target.rows[0].branch, flags.branch, "Wrong Neon branch");
    let initial = false;
    if (archive || directory || transition) {
      const lock = await db.query(
        "SELECT pg_try_advisory_xact_lock(hashtext('sales_history.par_archive')) AS acquired",
      );
      assert(lock.rows[0].acquired, "Concurrent sales archive run");
    }
    if (archive) {
      initial = !target.rows[0].installed;
      if (initial)
        await db.query(
          readFileSync(
            join(__dirname, "../../migrations/0100_sales_history.sql"),
            "utf8",
          ),
        );
      await loadTable(db, "par_period", archive.periods, initial);
      await loadTable(db, "par_daily", archive.days, initial);
      await loadTable(db, "par_period_hour", archive.hours, initial);
      if (initial) {
        const mapped = await db.query(
          `
         INSERT INTO sales_history.par_store_map(store_number,store_id,valid_from,valid_through)
         SELECT d.store_number,s.id,min(d.business_date),max(d.business_date)
         FROM sales_history.par_daily d JOIN public.stores s
           ON s.brand_key='mooyah' AND ltrim(s.store_key,'0')=d.store_number
         WHERE d.store_number=ANY($1::text[]) GROUP BY d.store_number,s.id`,
          [release.stores],
        );
        assert.equal(
          mapped.rowCount,
          release.stores.length,
          "Directory changed",
        );
        await db.query(
          "ANALYZE sales_history.par_daily; ANALYZE sales_history.par_store_map",
        );
      }
    }
    if (directory) {
      assert(
        target.rows[0].installed,
        "Import PAR history before registering stores",
      );
      const state = await db.query(
        "SELECT to_regclass('sales_history.par_store_profiles') IS NULL AS missing",
      );
      initial = state.rows[0].missing;
      if (initial) {
        await db.query(
          "CREATE TEMP TABLE prior_daily ON COMMIT DROP AS TABLE sales_history.sales_daily",
        );
        await db.query(
          readFileSync(
            join(__dirname, "../../migrations/0101_mooyah_par_directory.sql"),
            "utf8",
          ),
        );
        const delta = await db.query(`
          WITH added AS (TABLE sales_history.sales_daily EXCEPT ALL TABLE pg_temp.prior_daily),
          removed AS (TABLE pg_temp.prior_daily EXCEPT ALL TABLE sales_history.sales_daily)
          SELECT (SELECT count(*)::int FROM removed) AS lost,
            count(*)::int AS gained,
            count(*) FILTER (WHERE a.brand_key<>'mooyah' OR p.store_id IS NULL OR a.sales_source<>'par_pos')::int AS outside_roster
          FROM added a LEFT JOIN sales_history.par_store_profiles p USING (store_id)`);
        assert.deepEqual(
          delta.rows,
          [{ lost: 0, gained: 5911, outside_roster: 0 }],
          "Existing sales changed or an unapproved store was included",
        );
      }
      const check = await db.query(
        readFileSync(join(__dirname, "directory-control.sql"), "utf8"),
      );
      console.table(check.rows);
      assert.deepEqual(
        check.rows,
        [
          {
            registered: 12,
            active: 10,
            temporary: "227",
            permanent: "277",
            enrollments: 0,
            days: 5911,
            differences: 0,
          },
        ],
        "Directory checks failed",
      );
    }
    if (transition) initial = await northborough(db);
    const review = await verify(db);
    if (initial && transition) {
      assert.deepEqual(
        Object.fromEntries(review.map((r) => [r.disposition, r.days])),
        { included: 33408 },
        "Expected all archived PAR days to be selected",
      );
    } else if (initial && directory) {
      assert.deepEqual(
        Object.fromEntries(review.map((r) => [r.disposition, r.days])),
        { included: 33403, overlap: 5 },
        "Unexpected PAR coverage after registration",
      );
    } else if (initial) {
      assert.deepEqual(
        Object.fromEntries(review.map((r) => [r.disposition, r.days])),
        { included: 27492, unmapped: 5911, overlap: 5 },
        "Review changes to PAR eligibility before import",
      );
    }
    if (flags.apply && initial) {
      await db.query("COMMIT");
      console.log(
        transition
          ? "Committed verified Northborough POS transition."
          : directory
            ? "Committed verified restaurant directory."
            : "Committed verified sales history.",
      );
    } else {
      await db.query("ROLLBACK");
      console.log(
        initial
          ? "Preview rolled back."
          : "Verified existing data. No changes.",
      );
    }
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

main().catch((e: Error & { code?: string; position?: string }) => {
  console.error(
    "Sales history stopped",
    e.code ?? e.name,
    e.message,
    e.position ?? "",
  );
  process.exitCode = 1;
});
