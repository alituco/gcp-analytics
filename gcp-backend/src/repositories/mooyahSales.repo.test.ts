import assert from "node:assert/strict";
import test from "node:test";
import type { Pool, QueryResultRow } from "pg";
import { withSharedSales } from "../services/sales/dashboardSources";
import { adapterExecution } from "../services/accessV2/adapterTestSupport";
import {
  accessDatabaseConfigured,
  createAccessTestPool,
} from "../services/accessV2/databaseTestSupport";
import {
  runWithAccessExecution,
  type AccessExecution,
} from "../services/accessV2/runtime";
import {
  readMooyahSales,
  SalesScopeError,
  type MooyahSalesView,
} from "./mooyahSales.repo";

const brand = "mooyah";
function execution(
  view: MooyahSalesView,
  includePrior = false,
): AccessExecution {
  const moduleId = `${view}-sales` as const;
  const base = adapterExecution(brand, [
    ...(includePrior
      ? [
          {
            storeId: 21,
            startDate: "2025-12-09",
            endDateExclusive: "2025-12-10",
          },
        ]
      : []),
    { storeId: 21, startDate: "2026-12-08", endDateExclusive: "2026-12-10" },
    { storeId: 22, startDate: null, endDateExclusive: null },
  ]);
  return {
    ...base,
    context: null,
    operation: {
      kind: "module",
      operationId: "fixture",
      brandKey: brand,
      moduleId,
      action: "read",
      scopeAdapter: moduleId,
    },
    scopes: { [brand]: { ...base.scopes[brand], moduleId } },
    loaded: {
      ...base.loaded,
      stores: base.loaded.stores.map((s) => ({ ...s, brandKey: brand })),
    },
  };
}

test("MOOYAH sales rejects unscoped callers and grants for a different report", async () => {
  await assert.rejects(
    readMooyahSales("daily", "2026-12-09", null),
    SalesScopeError,
  );
  await runWithAccessExecution(execution("weekly"), async () => {
    await assert.rejects(
      readMooyahSales("hourly", null, null),
      SalesScopeError,
    );
  });
});

test(
  "MOOYAH queries clip roster, date defaults, daily, weekly and hourly to rollout and ownership",
  { skip: !accessDatabaseConfigured },
  async (t) => {
    const pool = createAccessTestPool();
    const client = await pool.connect();
    try {
      // Isolated per connection; the same SQL runs against small temporary source tables.
      await client.query(`CREATE TEMP TABLE stores(id bigint,store_key text,display_name text,brand_key text,comp boolean DEFAULT false);
      CREATE TEMP TABLE mooyah_plum_franchisees(store_key text,groups jsonb,dsr_included boolean);
      INSERT INTO mooyah_plum_franchisees VALUES
        ('A','[]',true),('B','[]',false),('C','[]',true),
        ('24','[{"id":"501","name":"East"},{"id":"502","name":"West"}]',true);
      CREATE TEMP TABLE plum_ingestion_runs(brand_key text,status text,failed_rows jsonb);
      INSERT INTO plum_ingestion_runs VALUES ('mooyah','partial','[{"storeKey":"24","reason":"2026-12-09: site 400: unavailable"}]');
      CREATE TEMP TABLE mooyah_sales_reporting_stores(store_id bigint);
      CREATE TEMP TABLE plum_daily_store_sales(store_id bigint,business_date date,brand_key text,
        source text,no_data boolean,net_sales numeric,gross_sales numeric,tax numeric,trans_count integer);
      CREATE TEMP TABLE mooyah_plum_revenue_centers(store_id bigint,business_date date,centers jsonb);
      INSERT INTO mooyah_plum_revenue_centers VALUES
        (21,'2026-12-09','[{"name":"Dine In","netCents":1500,"checks":2}]'),
        (23,'2026-12-09','[{"name":"Dine In","netCents":800,"checks":1}]');
      CREATE TEMP TABLE mooyah_plum_hourly_sales(store_id bigint,business_date date,hour integer,net_sales numeric,trans_count integer);
      INSERT INTO stores(id,store_key,display_name,brand_key) VALUES (21,'A','A','mooyah'),(22,'B','Not in rollout','mooyah'),(23,'C','Other operator','mooyah');
      INSERT INTO stores(id,store_key,display_name,brand_key) VALUES (24,'24','No sales','mooyah'),(25,'25','Directory only','mooyah');
      INSERT INTO mooyah_sales_reporting_stores VALUES (21),(23);
      INSERT INTO plum_daily_store_sales VALUES
        (21,'2025-12-09','mooyah','plum_pos',false,22.15,25,2.85,1),
        (21,'2025-12-10','mooyah','plum_pos',false,50,56,6,2),
        (21,'2026-12-07','mooyah','plum_pos',false,100,110,10,2),
        (21,'2026-12-08','mooyah','plum_pos',true,0,0,0,0),
        (21,'2026-12-10','mooyah','plum_pos',false,900,940,40,20),
        (22,'2026-12-15','mooyah','plum_pos',false,700,740,40,20),
        (23,'2026-12-15','mooyah','plum_pos',false,800,840,40,20);
      -- The native hourly report can disagree with Daily and omit idle intervals.
      INSERT INTO mooyah_plum_hourly_sales VALUES (21,'2026-12-08',0,17.30,1),(21,'2026-12-08',27,3.70,1),
        (21,'2026-12-09',15,11.15,1),(21,'2026-12-09',16,0,0);
      INSERT INTO mooyah_plum_hourly_sales SELECT s.id, d.day, h, 0, 0
        FROM (values (21),(22),(23)) s(id) CROSS JOIN (values ('2026-12-10'::date)) d(day)
        CROSS JOIN generate_series(0,23) h;`);
      const db = {
        query: <T extends QueryResultRow>(sql: string, params: unknown[]) =>
          client.query<T>(
            sql
              .replaceAll("public.", "pg_temp.")
              .replaceAll("sales_history.", "pg_temp."),
            params,
          ),
      } as Pick<Pool, "query">;
      for (const view of ["daily", "weekly", "hourly"] as const) {
        const base = execution(view);
        const platform = {
          kind: "platform",
          userId: 1,
          contextKey: "platform",
          revision: "1",
        } as const;
        await runWithAccessExecution(
          {
            ...base,
            context: { ...platform, kind: "account", contexts: [platform] },
            loaded: {
              ...base.loaded,
              stores: [21, 22, 23, 24, 25].map((storeId) => ({
                ...base.loaded.stores[0],
                storeId,
                storeKey: String(storeId),
              })),
            },
            scopes: {
              [brand]: {
                ...base.scopes[brand],
                windows: [21, 22, 23, 24, 25].map((storeId) => ({
                  storeId,
                  startDate: null,
                  endDateExclusive: null,
                })),
              },
            },
          },
          async () => {
            const result = await readMooyahSales(view, "2026-12-09", null, db);
            assert.deepEqual(
              result.stores.map((s) => s.id).sort(),
              view === "daily" ? [21, 23, 24] : [21, 22, 23, 24],
            );
            if (view === "daily") {
              const active = await readMooyahSales(
                view,
                "2026-12-15",
                null,
                db,
              );
              assert.deepEqual(
                active.days.map((day) => day.storeId),
                [23],
              );
              await assert.rejects(
                readMooyahSales(view, "2026-12-15", 22, db),
                SalesScopeError,
              );
            }
            const filters = await readMooyahSales(
              view,
              "2026-12-09",
              null,
              db,
              "DAY",
              null,
              7,
            );
            assert.deepEqual(
              filters.stores.find((store) => store.id === 24)?.franchisees,
              [
                { id: "501", name: "East" },
                { id: "502", name: "West" },
              ],
            );
          },
        );
      }
      for (const [view, max] of [
        ["daily", 84],
        ["weekly", 12],
      ] as const) {
        const base = execution(view);
        const fixture = {
          ...base,
          scopes: {
            [brand]: {
              ...base.scopes[brand],
              windows: [
                { storeId: 21, startDate: null, endDateExclusive: null },
              ],
            },
          },
        };
        await runWithAccessExecution(fixture, async () => {
          const r = await readMooyahSales(view, "2026-12-09", 21, db);
          assert.equal(r.history.length, max);
          assert.ok(r.history.every((row) => row.reported <= row.expected));
          assert.equal(r.history.at(-1)?.end, "2026-12-09");
          assert.equal(r.history.at(-1)?.priorNetCents, null);
        });
      }
      for (const view of ["daily", "weekly"] as const) {
        await runWithAccessExecution(execution(view), async () => {
          const labeled = await readMooyahSales(
            view,
            "2026-12-09",
            null,
            db,
            "DAY",
            null,
            30,
            view === "weekly",
          );
          assert.deepEqual(labeled.revenue_centers, [
            {
              storeId: 21,
              date: "2026-12-09",
              centers: [{ name: "Dine In", netCents: 1500, checks: 2 }],
            },
          ]);
        });
      }
      await runWithAccessExecution(execution("daily"), async () => {
        const report = await readMooyahSales("daily", null, null, db);
        assert.equal(report.date, "2026-12-08");
        assert.deepEqual(
          report.stores.map((s) => s.id),
          [21],
        );
        assert.deepEqual(report.days, [
          {
            storeId: 21,
            date: "2026-12-08",
            netCents: 0,
            grossCents: 0,
            taxCents: 0,
            checks: 0,
          },
        ]);
        assert.deepEqual(report.history, [
          {
            start: "2026-12-08",
            end: "2026-12-08",
            expected: 1,
            reported: 1,
            checks: 0,
            netCents: 0,
            priorNetCents: null,
          },
        ]);
        assert.deepEqual(report.comparison, {
          start: "2025-12-09",
          end: "2025-12-09",
          expected: [],
          days: [],
        });
        for (const rejected of [22, 23, 99])
          await assert.rejects(
            readMooyahSales("daily", null, rejected, db),
            SalesScopeError,
          );
      });
      await runWithAccessExecution(execution("weekly"), async () => {
        const report = await readMooyahSales("weekly", "2026-12-10", 21, db);
        assert.equal(report.start, "2026-12-07");
        assert.deepEqual(
          report.expected.map((r) => r.date),
          ["2026-12-08", "2026-12-09"],
        );
        assert.deepEqual(
          report.days.map((r) => r.date),
          ["2026-12-08"],
        );
      });
      await runWithAccessExecution(execution("weekly", true), async () => {
        const report = await readMooyahSales("weekly", "2026-12-10", 21, db);
        assert.deepEqual(report.history, [
          {
            start: "2026-12-07",
            end: "2026-12-09",
            expected: 2,
            reported: 1,
            checks: 0,
            netCents: 0,
            priorNetCents: null,
          },
        ]);
        assert.deepEqual(report.comparison?.expected, [
          { storeId: 21, date: "2025-12-09" },
        ]);
        assert.deepEqual(
          report.comparison?.days.map((d) => d.netCents),
          [2215],
        );
      });
      await runWithAccessExecution(execution("hourly"), async () => {
        const report = await readMooyahSales("hourly", null, 21, db);
        // Native Dec 9 bins exist with no Daily row that day.
        assert.equal(report.date, "2026-12-09");
        assert.deepEqual(report.days, []);
        assert.deepEqual(
          report.hourly.map((r) => [r.hour, r.netCents, r.checks]),
          [
            [15, 1115, 1],
            [16, 0, 0],
          ],
        );
        assert.deepEqual(report.history, []);
        const tuesday = await readMooyahSales(
          "hourly",
          "2026-12-09",
          21,
          db,
          "WTD",
          2,
        );
        assert.equal(tuesday.start, "2026-12-07");
        assert.deepEqual(tuesday.expected, [
          { storeId: 21, date: "2026-12-08" },
        ]);
        // Daily reports zero, but Hourly reports these explicit bins totaling $21 / 2.
        assert.deepEqual(
          tuesday.hourly.map((r) => [r.hour, r.netCents, r.checks]),
          [
            [0, 1730, 1],
            [27, 370, 1],
          ],
        );
        assert.deepEqual(tuesday.days, []);
        const wednesday = await readMooyahSales(
          "hourly",
          "2026-12-09",
          21,
          db,
          "4W",
          3,
        );
        assert.equal(wednesday.start, "2026-11-12");
        assert.deepEqual(wednesday.expected, [
          { storeId: 21, date: "2026-12-09" },
        ]);
        assert.equal(wednesday.hourly.length, 2);
        assert.equal(report.comparison, null);
        assert.ok(report.hourly.every((r) => r.storeId === 21));
        assert.deepEqual(
          (await readMooyahSales("hourly", "2026-12-10", 21, db)).hourly,
          [],
        );
      });
      await t.test(
        "shared reports preserve ownership, roster and the reviewed PAR cutover",
        async () => {
          await client.query(`
          CREATE TEMP TABLE par_store_map(store_id bigint,plum_start_date date);
          INSERT INTO par_store_map VALUES (21,'2026-12-09'),(24,NULL),(25,NULL);
          CREATE TEMP TABLE sales_daily(brand_key text,store_id bigint,business_date date,
            sales_source text,net_sales_cents bigint,gross_sales_cents bigint,tax_cents bigint,trans_count integer);
          INSERT INTO sales_daily VALUES
            ('mooyah',21,'2025-12-09','par_pos',900,940,NULL,1),
            ('mooyah',21,'2026-12-07','par_pos',200,200,NULL,1),
            ('mooyah',21,'2026-12-08','par_pos',1234,1299,NULL,2),
            ('mooyah',21,'2026-12-09','plum_pos',1100,1200,50,3),
            ('mooyah',21,'2026-12-11','par_pos',4500,5000,NULL,1),
            ('rusty_taco',21,'2026-12-09','plum_pos',800,800,0,1),
            ('mooyah',24,'2026-12-09','par_pos',9100,9100,NULL,1),
            ('mooyah',25,'2026-12-09','par_pos',8200,8200,NULL,1);
          CREATE TEMP TABLE sales_hourly(brand_key text,store_id bigint,business_date date,
            hour integer,net_sales_cents bigint,trans_count integer);
          INSERT INTO sales_hourly VALUES
            ('mooyah',21,'2026-12-07',9,100,1),
            ('mooyah',21,'2026-12-08',27,350,1),
            ('mooyah',21,'2026-12-09',12,1010,2),
            ('mooyah',21,'2026-12-10',12,200,1),
            ('dunn_brothers',21,'2026-12-09',12,2100,5);
        `);
          for (const view of ["daily", "weekly", "hourly"] as const) {
            const base = execution(view);
            const platform = {
              ...base,
              context: adapterExecution(brand).context,
              loaded: {
                ...base.loaded,
                stores: [21, 22, 23, 24, 25].map((storeId) => ({
                  ...base.loaded.stores[0],
                  storeId,
                  storeKey: String(storeId),
                })),
              },
              scopes: {
                [brand]: {
                  ...base.scopes[brand],
                  windows: [21, 22, 23, 24, 25].map((storeId) => ({
                    storeId,
                    startDate: null,
                    endDateExclusive: null,
                  })),
                },
              },
            };
            await runWithAccessExecution(platform, async () => {
              const legacy = await readMooyahSales(
                view,
                "2026-12-09",
                null,
                db,
              );
              await withSharedSales(brand, view, async () => {
                const shared = await readMooyahSales(view, null, null, db);
                assert.deepEqual(shared.stores, legacy.stores);
                assert.ok(shared.stores.some((s) => s.id === 24));
                assert.ok(!shared.stores.some((s) => s.id === 25));
                assert.ok(shared.days.every((d) => d.storeId === 21));
                if (view === "daily") {
                  const lookback = await readMooyahSales(
                    view,
                    "2026-12-09",
                    null,
                    db,
                    "DAY",
                    null,
                    1,
                  );
                  // The reviewed PAR sale predates both the requested day
                  // and its LY partner. Unreviewed PAR history never qualifies.
                  assert.deepEqual(lookback.comparisonStarts, [
                    { storeId: 21, date: "2025-12-09" },
                  ]);
                }
                assert.equal(
                  shared.date,
                  view === "hourly" ? "2026-12-10" : "2026-12-09",
                );
                await assert.rejects(
                  readMooyahSales(view, null, 25, db),
                  SalesScopeError,
                );
              });
            });
            await runWithAccessExecution(base, () =>
              withSharedSales(brand, view, async () => {
                const shared = await readMooyahSales(
                  view,
                  null,
                  21,
                  db,
                  "DAY",
                  null,
                  7,
                );
                assert.deepEqual(
                  shared.stores.map((s) => s.id),
                  [21],
                );
                assert.equal(shared.date, "2026-12-09");
                if (view === "hourly") {
                  assert.deepEqual(
                    shared.hourly.map((h) => [h.hour, h.netCents]),
                    [
                      [27, 350],
                      [12, 1010],
                    ],
                  );
                  assert.deepEqual(shared.days, []);
                } else {
                  assert.deepEqual(
                    shared.days.map((d) => [
                      d.date,
                      d.netCents,
                      d.grossCents,
                      d.taxCents,
                      d.checks,
                    ]),
                    [
                      ["2026-12-08", 1234, 1299, null, 2],
                      ["2026-12-09", 1100, 1200, 50, 3],
                    ],
                  );
                  assert.deepEqual(shared.comparison?.days, []);
                  assert.equal(
                    shared.history.reduce(
                      (sum, day) => sum + (day.netCents ?? 0),
                      0,
                    ),
                    2334,
                  );
                  if (view === "daily") {
                    assert.deepEqual(shared.comparisonStarts, []);
                    assert.deepEqual(
                      shared.dayparts
                        ?.map((d) => d.netCents)
                        .sort((a, b) => a - b),
                      [350, 1010],
                    );
                  }
                }
              }),
            );
            if (view !== "hourly") {
              await runWithAccessExecution(execution(view, true), () =>
                withSharedSales(brand, view, async () => {
                  const report = await readMooyahSales(
                    view,
                    "2026-12-08",
                    21,
                    db,
                  );
                  assert.deepEqual(
                    report.comparison?.days.map((d) => d.netCents),
                    [900],
                  );
                  assert.equal(report.history.at(-1)?.priorNetCents, 900);
                }),
              );
            }
          }
        },
      );
    } finally {
      client.release();
      await pool.end();
    }
  },
);
