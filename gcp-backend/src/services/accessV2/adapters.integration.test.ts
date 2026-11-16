import assert from "node:assert/strict";
import test from "node:test";
import { pool as applicationPool } from "../../config/db";
import {
  createAccessTestPool,
  accessDatabaseConfigured,
  requireAccessDatabaseWhenConfigured,
} from "./databaseTestSupport";
import { adapterExecution } from "./adapterTestSupport";
import { runWithAccessExecution } from "./runtime";
import {
  athenaAccessPredicate,
  compileScopedPostgresQuery,
  postgresAccessPredicate,
} from "./sqlScope";
import * as rusty from "../rusty/rusty.service";
import * as dunn from "../dunn/dunnDailySales.service";
import { getDunnHotColdAnalysis } from "../dunn/hotCold/analysis.service";
import { HotColdScopeUnavailableError } from "./hotColdScope";
import * as dunnWeekly from "../dunn/dunnWeeklySales.service";
import { buildRustyDailySalesTrafficCsv } from "../rusty/rustyDataExport.service";
import { buildDunnDailySalesTrafficCsv } from "../dunn/dunnDataExport.service";
import {
  getDunnHotColdAnalysisData,
  listDunnHotColdAvailableWeeks,
} from "../../repositories/dunnHotCold.repo";

requireAccessDatabaseWhenConfigured();

test(
  "real SQL adapters exclude outside stores/dates from every MVP response and export",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const db = createAccessTestPool();
    const client = await db.connect();
    t.after(async () => {
      client.release();
      await db.end();
    });
    // TEMP tables are connection-local; no application or other test tables change.
    await client.query(`
    CREATE TEMP TABLE stores(id bigint, store_key text, brand_key text, display_name text, owner_franchisee_id bigint, is_active boolean, comp boolean);
    CREATE TEMP TABLE franchisees(id bigint,name text);
    CREATE TEMP TABLE store_site_profile(store_id bigint,tags text[]);
    CREATE TEMP TABLE fiscal_periods(brand_key text,fiscal_year int,period_number int,quarter_number int,start_date date,end_date date);
    CREATE TEMP TABLE dunn_daily_report_store_groups(store_id bigint,brand_key text,report_group text,display_order int);
    CREATE TEMP TABLE pos_daily_store_sales_canonical(store_id bigint,brand_key text,business_date date,net_sales numeric,gross_sales numeric,tax numeric,trans_count bigint,no_data boolean,source_system text,source_scraped_at timestamptz);
    CREATE TEMP TABLE dunn_daily_store_sales(LIKE pos_daily_store_sales_canonical);
    CREATE TEMP TABLE rusty_daily_store_sales_overrides(store_id bigint,brand_key text,business_date date,net_sales numeric,trans_count bigint,active boolean);
    CREATE TEMP TABLE fact_store_day(store_id bigint,brand_key text,business_date date,check_count bigint,guest_count bigint,net_sales_cents bigint,gross_sales_cents bigint,taxes_cents bigint,total_cents bigint,tips_cents bigint,discounts_cents bigint);
    CREATE TEMP TABLE fact_store_day_channel(LIKE fact_store_day, rev_center_id text);
    CREATE TEMP TABLE fact_store_hour(LIKE fact_store_day, hour_of_day int);
    CREATE TEMP TABLE dunn_qu_store_hour_rev_center_v1(LIKE fact_store_day_channel,source_order_channel text,source_order_type text);
    CREATE TEMP TABLE toast_hourly_store_metrics(store_id bigint,brand_key text,business_date date,hour_index int,net_sales numeric,trans_count bigint);
    CREATE TEMP TABLE pos_store_source_periods(store_id bigint,brand_key text,source_system text,enabled boolean,effective_start_date date,effective_end_date date);
    INSERT INTO stores VALUES (11,'1','rusty_taco','Rusty allowed',1,true,true),(12,'2','rusty_taco','Rusty forbidden',1,true,true),(21,'1','dunn_brothers','Dunn allowed',1,true,true),(22,'2','dunn_brothers','Dunn forbidden',1,true,true);
    INSERT INTO franchisees VALUES(1,'Fixture business');
    INSERT INTO store_site_profile SELECT id,'{}' FROM stores;
    INSERT INTO fiscal_periods SELECT brand_key,2026,1,1,'2026-01-01','2026-12-31' FROM stores GROUP BY brand_key;
    INSERT INTO dunn_daily_report_store_groups SELECT id,brand_key,'zone_1',1 FROM stores WHERE brand_key='dunn_brothers';
    INSERT INTO pos_daily_store_sales_canonical
      SELECT s.id,s.brand_key,d::date,10,12,2,2,false,'plum_pos','2026-11-09'
      FROM stores s CROSS JOIN (SELECT generate_series('2026-11-02'::date,'2026-11-08'::date,'1 day') d UNION ALL SELECT generate_series('2025-11-03'::date,'2025-11-09'::date,'1 day')) days;
    INSERT INTO dunn_daily_store_sales SELECT * FROM pos_daily_store_sales_canonical WHERE brand_key='dunn_brothers';
    INSERT INTO fact_store_day SELECT store_id,brand_key,business_date,2,2,1000,1200,200,1200,0,0 FROM pos_daily_store_sales_canonical;
    INSERT INTO fact_store_day_channel SELECT *, 'counter' FROM fact_store_day;
    INSERT INTO fact_store_hour SELECT *, 10 FROM fact_store_day;
    INSERT INTO dunn_qu_store_hour_rev_center_v1 SELECT *, 'web','takeout' FROM fact_store_day_channel WHERE brand_key='dunn_brothers';
    INSERT INTO toast_hourly_store_metrics SELECT store_id,brand_key,business_date,10,10,2 FROM pos_daily_store_sales_canonical WHERE brand_key='rusty_taco';
    INSERT INTO pos_store_source_periods SELECT id,brand_key,'toast_pos',true,'2026-11-05',NULL FROM stores WHERE brand_key='rusty_taco';
    INSERT INTO rusty_daily_store_sales_overrides SELECT store_id,brand_key,business_date,10,2,true FROM pos_daily_store_sales_canonical WHERE brand_key='rusty_taco' AND business_date='2026-11-04';
  `);
    const tables = [
      "stores",
      "franchisees",
      "store_site_profile",
      "fiscal_periods",
      "dunn_daily_report_store_groups",
      "pos_daily_store_sales_canonical",
      "dunn_daily_store_sales",
      "rusty_daily_store_sales_overrides",
      "fact_store_day",
      "fact_store_day_channel",
      "fact_store_hour",
      "dunn_qu_store_hour_rev_center_v1",
      "toast_hourly_store_metrics",
      "pos_store_source_periods",
    ];
    const pattern = new RegExp(
      `(?<![A-Za-z0-9_])(?:(?:public|serving)\\.)?(${tables.sort((a, b) => b.length - a.length).join("|")})(?![A-Za-z0-9_])`,
      "g",
    );
    t.mock.method(
      applicationPool,
      "query",
      async (sql: unknown, values?: unknown[]) => {
        assert.equal(typeof sql, "string");
        return client.query(String(sql).replace(pattern, "pg_temp.$1"), values);
      },
    );
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("Scoped adapters must not contact an external service");
    });
    const asOf = "2026-11-08";
    const selected = [1, 2]; // Deliberately overbroad lower-layer arguments.
    const readAll = async (brand: "rusty_taco" | "dunn_brothers") => {
      const calls =
        brand === "rusty_taco"
          ? [
              () => rusty.getRustyKpis(asOf, "1W", selected, selected),
              () => rusty.getRustyDailyTrend(asOf, "1W", selected),
              () => rusty.getRustyTimeHorizons(asOf, selected, selected),
              () => rusty.getRustyLeaderboard(asOf, "1W", selected),
              () => rusty.getRustySalesChannels(asOf, selected),
              () => rusty.getRustySegments(asOf, "1W", selected),
              () =>
                rusty.getRustyDaypartSalesWithCoverage(asOf, "1W", selected),
              () =>
                rusty.getRustyHourlySales({
                  asOf,
                  period: "WTD",
                  allowedStoreIdNums: selected,
                  selectedStoreIdNum: null,
                }),
              () =>
                rusty.getRustyWeeklySummary({
                  asOf,
                  weeks: 1,
                  storeIds: selected,
                }),
              () => rusty.getRustyWeeklyStores({ asOf, storeIds: selected }),
              () =>
                rusty.getRustyWeeklyChannelMix({
                  asOf,
                  weeks: 1,
                  storeIds: selected,
                }),
              () =>
                rusty.getRustyStoreWeeklyHistory({
                  asOf,
                  weeks: 1,
                  storeId: 1,
                  storeIds: selected,
                }),
              () =>
                buildRustyDailySalesTrafficCsv({
                  startDate: "2026-11-02",
                  endDate: asOf,
                  storeIds: [1],
                  columns: [
                    "business_date",
                    "store_number",
                    "daily_sales",
                    "daily_traffic",
                  ],
                }),
            ]
          : [
              () => dunn.getDunnKpis(asOf, "1W", selected, selected),
              () => dunn.getDunnDailyTrend(asOf, "1W", selected),
              () => dunn.getDunnTimeHorizons(asOf, selected),
              () => dunn.getDunnLeaderboard(asOf, "1W", selected),
              () => dunn.getDunnSalesChannels(asOf, selected),
              () => dunn.getDunnSegments(asOf, "1W", selected),
              () => dunn.getDunnDaypartSalesWithCoverage(asOf, "1W", selected),
              () =>
                dunn.getDunnHourlySales({
                  asOf,
                  period: "WTD",
                  allowedStoreIdNums: selected,
                  selectedStoreIdNum: null,
                }),
              () =>
                dunnWeekly.getDunnWeeklySummary({
                  asOf,
                  weeks: 1,
                  storeIds: selected,
                }),
              () =>
                dunnWeekly.getDunnWeeklyStores({ asOf, storeIds: selected }),
              () =>
                dunnWeekly.getDunnWeeklyChannelMix({
                  asOf,
                  weeks: 1,
                  storeIds: selected,
                }),
              () =>
                dunnWeekly.getDunnStoreWeeklyHistory({
                  asOf,
                  weeks: 1,
                  storeId: 1,
                  storeIds: selected,
                }),
              () =>
                buildDunnDailySalesTrafficCsv({
                  startDate: "2026-11-02",
                  endDate: asOf,
                  storeIds: [1],
                  columns: [
                    "business_date",
                    "store_number",
                    "daily_sales",
                    "daily_traffic",
                  ],
                }),
            ];
      return runWithAccessExecution(adapterExecution(brand), async () => {
        const results: unknown[] = [];
        for (let i = 0; i < calls.length; i++) {
          try {
            results.push(await calls[i]());
          } catch (error) {
            throw new Error(`${brand} adapter ${i} failed`, { cause: error });
          }
        }
        return results;
      });
    };
    const before = await Promise.all([
      readAll("rusty_taco"),
      readAll("dunn_brothers"),
    ]);
    const flagged = await runWithAccessExecution(adapterExecution(), () =>
      rusty.getRustyKpis(asOf, "1W", selected, selected, true),
    );
    const [{ supportingText, ...flaggedFirst }, ...flaggedRest] = flagged;
    assert.match(
      supportingText ?? "",
      /unavailable for date-limited ownership/,
    );
    assert.deepEqual(
      [flaggedFirst, ...flaggedRest],
      before[0][0],
      "Legacy rating flag cannot reopen an unscoped source or change its numeric metrics",
    );
    for (const brand of before) {
      const csv = brand.at(-1) as { csv: string; rowCount: number };
      assert.equal(csv.rowCount, 4);
      assert.match(csv.csv, /2026-11-03/);
      assert(!csv.csv.includes("2026-11-02"));
      assert(!csv.csv.includes("2026-11-07"));
    }
    // Change every forbidden fact drastically, including prior-year denominators,
    // Toast/QU channel sources, canonical fallback data and current store metadata.
    for (const table of [
      "pos_daily_store_sales_canonical",
      "dunn_daily_store_sales",
      "toast_hourly_store_metrics",
    ])
      await client.query(
        `UPDATE pg_temp.${table} SET net_sales=999999,trans_count=88888 WHERE store_id IN(12,22) OR business_date<'2026-11-03' OR business_date>='2026-11-07'`,
      );
    for (const table of [
      "fact_store_day",
      "fact_store_day_channel",
      "fact_store_hour",
      "dunn_qu_store_hour_rev_center_v1",
    ])
      await client.query(
        `UPDATE pg_temp.${table} SET net_sales_cents=99999999,check_count=88888,guest_count=77777,gross_sales_cents=99999999,taxes_cents=66666 WHERE store_id IN(12,22) OR business_date<'2026-11-03' OR business_date>='2026-11-07'`,
      );
    await client.query(
      "UPDATE pg_temp.rusty_daily_store_sales_overrides SET net_sales=999999,trans_count=88888 WHERE store_id=12",
    );
    await client.query(
      "UPDATE pg_temp.stores SET comp=false,display_name='Changed unauthorized label' WHERE id IN(12,22)",
    );
    const after = await Promise.all([
      readAll("rusty_taco"),
      readAll("dunn_brothers"),
    ]);
    assert.deepEqual(
      after,
      before,
      "Forbidden facts must not change charts, ranks, denominators, totals, exports or receipt-derived coverage",
    );
    // An allowed-row change must remain visible: this also detects a vacuous deny-all adapter.
    await client.query(
      "UPDATE pg_temp.pos_daily_store_sales_canonical SET net_sales=20 WHERE store_id=11 AND business_date='2026-11-03'",
    );
    const changed = await readAll("rusty_taco");
    assert.notDeepEqual(changed, before[0]);
  },
);

test(
  "Postgres and Athena predicates agree on exact rows, full history, reacquisition gaps and brand collisions",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const db = createAccessTestPool();
    const client = await db.connect();
    t.after(async () => {
      client.release();
      await db.end();
    });
    await client.query(
      "CREATE TEMP TABLE access_facts(store_id bigint,store_number bigint,business_date date,value int)",
    );
    await client.query(
      "INSERT INTO access_facts SELECT id,id%10,d,1 FROM unnest(ARRAY[11,12,21]) id CROSS JOIN generate_series('2026-11-01'::date,'2026-11-20'::date,'1 day') d",
    );
    for (const windows of [
      [{ storeId: 11, startDate: null, endDateExclusive: null }],
      [
        {
          storeId: 11,
          startDate: "2026-11-03",
          endDateExclusive: "2026-11-07",
        },
        {
          storeId: 11,
          startDate: "2026-11-10",
          endDateExclusive: "2026-11-12",
        },
      ],
      [],
    ])
      await runWithAccessExecution(
        adapterExecution("rusty_taco", windows),
        async () => {
          const sql = `SELECT store_id,business_date::text FROM access_facts f WHERE ${postgresAccessPredicate({ store: "f.store_id", date: "f.business_date" })} ORDER BY 1,2`;
          const pg = await client.query(
            compileScopedPostgresQuery("rusty_taco", sql),
          );
          const equivalent = await client.query(
            `SELECT store_id,business_date::text FROM access_facts f WHERE ${athenaAccessPredicate("rusty_taco", { store: "f.store_id", date: "f.business_date" })} ORDER BY 1,2`,
          );
          assert.deepEqual(equivalent.rows, pg.rows);
          assert.equal(
            pg.rows.length,
            windows.length === 0 ? 0 : windows[0].startDate === null ? 20 : 6,
          );
          assert(pg.rows.every((row) => Number(row.store_id) === 11));
        },
      );
  },
);

test(
  "Hot/Cold aggregate and publication SQL exclude indivisible unauthorized weeks before SUM",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const db = createAccessTestPool();
    const client = await db.connect();
    t.after(async () => {
      client.release();
      await db.end();
    });
    await client.query(`
    CREATE TEMP TABLE dunn_hot_cold_weekly_item_v1(refresh_run_id bigint,store_id_num int,item_id text,item_name text,drink_name text,resolved_temperature text,quantity numeric,parent_net_sales_cents bigint,modifier_net_sales_cents bigint,parent_line_count bigint);
    CREATE TEMP TABLE dunn_hot_cold_week_publications(week_start date,refresh_run_id bigint,published_at timestamptz);
    CREATE TEMP TABLE dunn_hot_cold_refresh_runs(id bigint,metadata jsonb);
    CREATE TEMP TABLE fiscal_periods(brand_key text,fiscal_year int,period_number int,quarter_number int,start_date date,end_date date);
    CREATE TEMP TABLE stores(id bigint,brand_key text,store_key text,display_name text,is_active boolean);
    INSERT INTO stores VALUES(21,'dunn_brothers','1','allowed',true),(22,'dunn_brothers','2','forbidden',true);
    INSERT INTO fiscal_periods VALUES('dunn_brothers',2026,11,4,'2026-11-02','2026-11-29');
    INSERT INTO dunn_hot_cold_week_publications VALUES('2026-11-02',1,'2026-11-09'),('2026-11-09',2,'2026-11-16');
    INSERT INTO dunn_hot_cold_refresh_runs VALUES(1,'{}'),(2,'{}');
    INSERT INTO dunn_hot_cold_weekly_item_v1 VALUES(1,1,'a','Coffee','Coffee','hot',10,1000,0,5),(1,2,'b','Forbidden','Forbidden','cold',999,99999,0,99),(2,1,'a','Coffee','Coffee','hot',888,88888,0,88);
  `);
    const tables = [
      "dunn_hot_cold_weekly_item_v1",
      "dunn_hot_cold_week_publications",
      "dunn_hot_cold_refresh_runs",
      "fiscal_periods",
      "stores",
    ];
    const pattern = new RegExp(
      `(?<![A-Za-z0-9_])(?:(?:public|serving)\\.)?(${tables.join("|")})(?![A-Za-z0-9_])`,
      "g",
    );
    t.mock.method(
      applicationPool,
      "query",
      async (sql: unknown, values?: unknown[]) =>
        client.query(String(sql).replace(pattern, "pg_temp.$1"), values),
    );
    const execution = adapterExecution("dunn_brothers", [
      { storeId: 21, startDate: "2026-11-02", endDateExclusive: "2026-11-12" },
    ]);
    const input = {
      storeIds: [1, 2],
      publications: [
        {
          weekStart: "2026-11-02",
          refreshRunId: "1",
          generatedAt: "2026-11-09T00:00:00Z",
        },
        {
          weekStart: "2026-11-09",
          refreshRunId: "2",
          generatedAt: "2026-11-16T00:00:00Z",
        },
      ],
      selectionStartWeek: "2026-11-02",
      selectionEndWeek: "2026-11-09",
      selectedWeekCutoff: "2026-11-09",
      windowStart: "2026-11-02",
      windowEnd: "2026-11-09",
    };
    const read = () =>
      runWithAccessExecution(execution, () =>
        Promise.all([
          getDunnHotColdAnalysisData(input),
          listDunnHotColdAvailableWeeks(),
        ]),
      );
    const before = await read();
    await runWithAccessExecution(execution, async () => {
      const result = await getDunnHotColdAnalysis({
        storeIds: [1],
        availableStoreIds: [1, 2],
        weeks: 4,
        weekStart: "2026-11-02",
      });
      assert.equal(result.totals.hotQuantity, 10);
      assert.deepEqual(
        result.stores.map((store) => store.storeId),
        ["1"],
      );
      assert.deepEqual(result.accessCoverage, {
        policy: "complete_store_weeks",
        partialWeeksWithheld: true,
      });
      await assert.rejects(
        getDunnHotColdAnalysis({
          storeIds: [1],
          availableStoreIds: [1],
          weeks: 4,
          weekStart: "2026-11-09",
        }),
        HotColdScopeUnavailableError,
      );
      await assert.rejects(
        getDunnHotColdAnalysis({
          storeIds: [1],
          availableStoreIds: [1],
          weeks: 4,
          periodStart: "2026-11-02",
        }),
        HotColdScopeUnavailableError,
      );
    });
    assert.equal(before[0].totals.hotQuantity, 10);
    assert.equal(before[0].totals.coldQuantity, 0);
    assert.deepEqual(
      before[1].map((p) => p.weekStart),
      ["2026-11-02"],
    );
    await client.query(
      "UPDATE dunn_hot_cold_weekly_item_v1 SET quantity=777777,parent_net_sales_cents=77777777,parent_line_count=77777 WHERE store_id_num=2 OR refresh_run_id=2",
    );
    assert.deepEqual(await read(), before);
  },
);

test(
  "Hot/Cold publication prefilter preserves multi-store ownership windows and fails closed",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const db = createAccessTestPool();
    const client = await db.connect();
    t.after(async () => {
      client.release();
      await db.end();
    });
    await client.query(`
      CREATE TEMP TABLE dunn_hot_cold_weekly_item_v1(refresh_run_id bigint, store_id_num int);
      CREATE TEMP TABLE dunn_hot_cold_week_publications(week_start date, refresh_run_id bigint, published_at timestamptz);
      CREATE TEMP TABLE dunn_hot_cold_refresh_runs(id bigint, metadata jsonb);
      INSERT INTO dunn_hot_cold_week_publications VALUES
        ('2026-10-26', 1, '2026-11-02'), ('2026-11-02', 2, '2026-11-09'),
        ('2026-11-09', 3, '2026-11-16'), ('2026-11-16', 4, '2026-11-23'),
        ('2026-11-23', 5, '2026-11-30');
      INSERT INTO dunn_hot_cold_refresh_runs SELECT n, '{}'::jsonb FROM generate_series(1, 5) n;
      INSERT INTO dunn_hot_cold_weekly_item_v1 VALUES
        (1, 1), (2, 1), (2, 2), (3, 1), (3, 2), (4, 1), (5, 3);
    `);
    const query = t.mock.method(
      applicationPool,
      "query",
      async (sql: unknown, values?: unknown[]) =>
        client.query(
          String(sql).replace(
            /\b(?:public|serving)\.(dunn_hot_cold_\w+)/g,
            "pg_temp.$1",
          ),
          values,
        ),
    );
    const execution = adapterExecution("dunn_brothers", [
      { storeId: 21, startDate: "2026-10-26", endDateExclusive: "2026-11-02" },
      { storeId: 21, startDate: "2026-11-16", endDateExclusive: "2026-11-23" },
      { storeId: 22, startDate: "2026-11-03", endDateExclusive: "2026-11-16" },
    ]);
    execution.loaded.stores.find(
      (store) => store.storeId === 22,
    )!.ownerFranchiseeId = 2;
    execution.loaded.stores.push({
      ...execution.loaded.stores[2],
      storeId: 23,
      storeKey: "3",
    });
    const weeks = await runWithAccessExecution(
      execution,
      listDunnHotColdAvailableWeeks,
    );
    // The second franchisee's complete Nov 9 week is visible, but its partial
    // Nov 2 week, store 1's ownership gap, and ungranted store 3 are excluded.
    assert.deepEqual(
      weeks.map((week) => week.weekStart),
      ["2026-11-16", "2026-11-09", "2026-10-26"],
    );

    const empty = await runWithAccessExecution(
      adapterExecution("dunn_brothers", []),
      listDunnHotColdAvailableWeeks,
    );
    assert.deepEqual(empty, []);

    // An authorized numeric store cannot absorb another stable store's facts,
    // even when the collision is outside the current operation's windows.
    execution.loaded.stores.push({
      ...execution.loaded.stores[2],
      storeId: 24,
      storeKey: "001",
      ownerFranchiseeId: 3,
    });
    const previousCalls = query.mock.callCount();
    await assert.rejects(
      runWithAccessExecution(execution, listDunnHotColdAvailableWeeks),
      /Ambiguous numeric store identity/,
    );
    assert.equal(query.mock.callCount(), previousCalls);
  },
);
