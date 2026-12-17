import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import {
  collectHourly,
  hourlyCandidates,
  reconcileHours,
  nextBatch,
} from "./plumHourlyIngestion.service";
import type { PlumHourlyRequest } from "./nativePlumHours";

const one = { storeKey: "3769", businessDate: "2026-04-12" };
const two = { storeKey: "3770", businessDate: "2026-12-14" };
const hours = [
  { hour: 0, netCents: 0, checks: 0 },
  { hour: 23, netCents: 320, checks: 3 },
  { hour: 24, netCents: -20, checks: 0 },
];
const candidate = {
  ...one,
  storeId: "1",
  recent: false,
  netCents: "300",
  checks: 3,
  siteId: null,
  priorHours: null,
  hasActivity: true,
};
const adapter = {
  brand: "rusty_taco",
  fetch: async (pairs: PlumHourlyRequest[]) => ({
    generatedAt: new Date().toISOString(),
    hourlyReports: pairs.map((p) => ({
      ...p,
      siteId: Number(p.storeKey) + 10,
      hours,
    })),
    hourlyErrors: [],
  }),
};

test("Keep signed cents, real zeroes and extended hours. Reject lost buckets and wrong sites", async () => {
  const batch = await adapter.fetch([one]);
  const run = (extra: Partial<typeof candidate> = {}) =>
    reconcileHours(batch, [{ ...candidate, ...extra }])[0];
  assert.deepEqual(run().hours, hours);
  assert.equal(
    reconcileHours(batch, [{ ...candidate, priorHours: [1] }])[0].error,
    "missing_hours",
  );
  assert.equal(
    reconcileHours(batch, [{ ...candidate, siteId: "33" }])[0].error,
    "site_changed",
  );
  batch.hourlyReports[0].hours = [hours[0]];
  assert.equal(run().error, "unexpected_zero");
  assert.equal(run({ hasActivity: false }).hours?.length, 1);
  assert.throws(() => reconcileHours(batch, [{ ...candidate, ...two }]));
});
test("Historical batches use one store, capped at 30", () => {
  const other = { ...candidate, ...two, storeId: "2" };
  assert.deepEqual(nextBatch([candidate, other]), [candidate]);
  assert.equal(nextBatch(Array(50).fill(candidate)).length, 30);
  assert.deepEqual(nextBatch([{ ...candidate, recent: true }, other]), [
    { ...candidate, recent: true },
  ]);
});
const url = process.env.PLUM_HOURLY_TEST_DATABASE_URL;
test(
  "Isolated PostgreSQL pilot, source cutover, retries, resume, lease, refresh and sales view",
  { skip: !url },
  async () => {
    const parsed = new URL(url!);
    assert.ok(["127.0.0.1", "localhost"].includes(parsed.hostname));
    const db = new Pool({ connectionString: url, max: 1 });
    try {
      await db.query("BEGIN");
      await db.query(
        `
 CREATE TABLE public.stores(id bigint primary key,store_key text,brand_key text);
 CREATE TABLE public.plum_ingestion_configs(brand_key text primary key,schedule_timezone text,enabled boolean);
 CREATE TABLE public.plum_ingestion_runs(status text,started_at timestamptz);
 CREATE TABLE public.pos_daily_store_sales_canonical(brand_key text,store_id bigint,business_date date,trans_count bigint,net_sales numeric,no_data bool,source_system text);
 CREATE TABLE public.pos_store_source_periods(brand_key text,store_id bigint,source_system text,enabled boolean,effective_start_date date,effective_end_date date);
 INSERT INTO public.stores VALUES (1,'003769','rusty_taco'),(2,'3770','rusty_taco'),(3,'3769','mooyah');
 INSERT INTO public.plum_ingestion_configs VALUES('rusty_taco',case when (now() at time zone 'UTC')::time < time '06:00' then 'Asia/Tokyo' else 'UTC' end,true);
 INSERT INTO public.pos_daily_store_sales_canonical VALUES
 ('rusty_taco',1,'2026-04-12',3,3,false,'altametrics'),
 ('rusty_taco',2,'2026-12-14',3,3,false,'plum_pos'),
 ('rusty_taco',1,'2026-04-14',null,null,true,'plum_pos'),
 ('rusty_taco',1,'2026-08-11',3,3,false,'plum_pos'),
 ('rusty_taco',1,'2026-08-12',3,3,false,'toast_pos'),
 ('mooyah',3,'2026-04-12',3,3,false,'plum_pos'),
 ('rusty_taco',1,'2026-04-06',3,3,false,'plum_pos'),
 ('rusty_taco',1,'2099-04-12',3,3,false,'plum_pos');
 INSERT INTO public.pos_store_source_periods VALUES('rusty_taco',1,'toast_pos',true,'2026-08-11',null);
 `.replaceAll("2026-", "2020-"),
      );
      const sql = readFileSync(
        resolve(__dirname, "../../migrations/0099_plum_hourly_sales.sql"),
        "utf8",
      )
        .replace("BEGIN;", "")
        .replace("COMMIT;", "")
        .replaceAll("2026-", "2020-");
      await db.query(sql);
      await db.query(sql);
      const run = () => collectHourly(adapter, {}, true, db);
      const due = () =>
        db.query("UPDATE public.plum_hourly_jobs SET next_run_at=now()");
      const report = async () =>
        (
          await db.query(
            "SELECT * FROM public.plum_hourly_reports ORDER BY store_id,business_date",
          )
        ).rows;
      assert.equal((await run()).status, "deferred");
      const candidates = await hourlyCandidates(db, adapter.brand, {}, false);
      assert.equal(candidates.length, 3);
      const pilot = [one, two].map((p) => ({
        ...p,
        businessDate: p.businessDate.replace("2026", "2020"),
      }));
      await db.query(
        "UPDATE public.plum_hourly_jobs SET enabled=true,pilot=$1",
        [JSON.stringify(pilot)],
      );
      await db.query(
        "UPDATE public.pos_daily_store_sales_canonical SET trans_count=7 WHERE store_id=2",
      );
      assert.equal((await run()).status, "pilot_mismatch");
      assert.deepEqual(await report(), []);
      await due();
      await db.query(
        "UPDATE public.pos_daily_store_sales_canonical SET trans_count=3 WHERE store_id=2",
      );
      assert.equal((await run()).status, "pilot_passed");
      assert.equal((await report()).length, 2);
      await due();
      await assert.rejects(
        collectHourly(
          {
            ...adapter,
            fetch: async () => {
              throw Error("offline");
            },
          },
          {},
          true,
          db,
        ),
        /offline/,
      );
      assert.equal((await report()).length, 2);
      await due();
      const bad = {
        ...adapter,
        fetch: async (pairs: PlumHourlyRequest[]) => ({
          generatedAt: new Date().toISOString(),
          hourlyReports: [],
          hourlyErrors: pairs.map((p) => ({ ...p, reason: "no_data" })),
        }),
      };
      assert.equal((await collectHourly(bad, {}, true, db)).status, "partial");
      assert.equal((await report())[1].hours, null);
      await due();
      assert.equal((await run()).status, "no_due_work");
      await db.query(
        "UPDATE public.plum_hourly_reports SET attempted_at=now()-interval '2 hours'",
      );
      await due();
      assert.equal((await run()).status, "no_due_work");
      await db.query(
        "UPDATE public.pos_daily_store_sales_canonical SET no_data=false WHERE no_data",
      );
      await due();
      assert.equal((await run()).stored, 1);
      await due();
      assert.equal((await run()).status, "no_due_work");
      const range = { from: "2020-04-12", to: "2020-04-12", refresh: true };
      assert.equal(
        (await collectHourly(bad, range, false, db)).status,
        "partial",
      );
      assert.deepEqual((await report())[0].hours, hours);
      assert.equal((await collectHourly(adapter, range, false, db)).stored, 1);
      assert.equal((await report()).length, 3);
      const totals = await db.query(
        "SELECT count(*)::int n,sum(net_sales)::int sales,sum(trans_count)::int checks FROM public.plum_hourly_sales",
      );
      assert.deepEqual(totals.rows, [{ n: 9, sales: 9, checks: 9 }]);
      await db.query(
        "UPDATE public.plum_hourly_jobs SET lease_id=gen_random_uuid(),lease_until=now()+interval '10 minutes'",
      );
      assert.equal(
        (await collectHourly(adapter, range, false, db)).status,
        "deferred",
      );
      await db.query(
        "UPDATE public.plum_hourly_jobs SET lease_until=now()-interval '1 minute',extra_dates=ARRAY['2020-04-06'::date]",
      );
      assert.equal((await collectHourly(adapter, {}, false, db)).stored, 1);
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  },
);

test(
  "Dunn switches a complete day only after its Plum transition and retains warehouse history on gaps",
  { skip: !url },
  async () => {
    assert.ok(["127.0.0.1", "localhost"].includes(new URL(url!).hostname));
    const db = new Pool({ connectionString: url, max: 1 });
    try {
      await db.query("BEGIN");
      await db.query(`
      CREATE SCHEMA serving;
      CREATE SCHEMA sales_history;
      CREATE TABLE public.stores(id bigint primary key,store_key text,brand_key text);
      CREATE TABLE public.plum_ingestion_configs(brand_key text primary key,schedule_timezone text,enabled boolean);
      CREATE TABLE public.plum_ingestion_runs(status text,started_at timestamptz);
      CREATE TABLE public.pos_daily_store_sales_canonical(brand_key text,store_id bigint,business_date date,trans_count bigint,net_sales numeric,no_data bool,source_system text);
      CREATE TABLE public.pos_store_source_periods(brand_key text,store_id bigint,source_system text,enabled boolean,effective_start_date date,effective_end_date date);
      CREATE TABLE public.dunn_store_source_transitions(brand_key text,store_id bigint,plum_start_date date);
      CREATE TABLE serving.fact_store_hour(brand_key text,store_id bigint,business_date date,hour_of_day int,net_sales_cents bigint,check_count int);
      CREATE TABLE public.toast_hourly_store_metrics(brand_key text,store_id bigint,business_date date,hour_index int,net_sales numeric,trans_count int);
      CREATE TABLE public.mooyah_plum_hourly_sales(store_id bigint,business_date date,hour int,net_sales numeric,trans_count int);
      INSERT INTO public.stores VALUES (41,'006','dunn_brothers');
      INSERT INTO public.plum_ingestion_configs VALUES ('dunn_brothers','UTC',true);
      INSERT INTO public.dunn_store_source_transitions VALUES('dunn_brothers',41,'2020-06-02');
      INSERT INTO public.pos_daily_store_sales_canonical
      SELECT 'dunn_brothers',41,'2020-06-01'::date+i,1,3,false,'plum_pos' FROM generate_series(0,2) i;
      INSERT INTO serving.fact_store_hour
      SELECT brand_key,store_id,business_date,8,300,1 FROM public.pos_daily_store_sales_canonical;
    `);
      const migration = (name: string) =>
        readFileSync(
          resolve(__dirname, "../../migrations/" + name + ".sql"),
          "utf8",
        )
          .replace("BEGIN;", "")
          .replace("COMMIT;", "");
      await db.query(migration("0099_plum_hourly_sales"));
      await db.query(migration("0105_dunn_plum_hourly"));
      await db.query(migration("0105_dunn_plum_hourly"));
      await db.query(
        "UPDATE public.plum_hourly_jobs SET start_date='2019-01-01' WHERE brand_key='dunn_brothers'",
      );
      const candidates = await hourlyCandidates(db, "dunn_brothers", {}, false);
      assert.deepEqual(candidates.map((r) => r.businessDate).sort(), [
        "2020-06-02",
        "2020-06-03",
      ]);
      const native = Array.from({ length: 25 }, (_, hour) => ({
        hour,
        netCents: hour === 7 ? 310 : hour === 24 ? -10 : 0,
        checks: hour === 7 ? 1 : 0,
      }));
      const source = {
        brand: "dunn_brothers",
        fetch: async (pairs: PlumHourlyRequest[]) => ({
          generatedAt: new Date().toISOString(),
          hourlyReports: pairs.map((pair) => ({
            ...pair,
            siteId: 2697,
            hours:
              pair.businessDate === "2020-06-02"
                ? native
                : native.map((h) => ({ ...h, netCents: 0, checks: 0 })),
          })),
          hourlyErrors: [],
        }),
      };
      const run = await collectHourly(source, {}, false, db);
      assert.equal(run.status, "partial");
      assert.equal(run.stored, 1);
      await db.query(
        "INSERT INTO public.plum_hourly_reports(brand_key,store_id,business_date,site_id,hours,scraped_at) VALUES('dunn_brothers',41,'2020-06-01',2697,$1,now())",
        [JSON.stringify(native)],
      );
      const { rows } = await db.query(
        `SELECT business_date::text AS day,sales_source,count(*)::int AS bins,sum(net_sales_cents)::int AS cents,sum(trans_count)::int AS checks FROM sales_history.sales_hourly GROUP BY 1,2 ORDER BY 1`,
      );
      assert.deepEqual(rows, [
        {
          day: "2020-06-01",
          sales_source: "fact_store_hour",
          bins: 1,
          cents: 300,
          checks: 1,
        },
        {
          day: "2020-06-02",
          sales_source: "plum_pos",
          bins: 25,
          cents: 300,
          checks: 1,
        },
        {
          day: "2020-06-03",
          sales_source: "fact_store_hour",
          bins: 1,
          cents: 300,
          checks: 1,
        },
      ]);
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  },
);
