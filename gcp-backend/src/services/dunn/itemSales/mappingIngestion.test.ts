import type { streamAthenaQueryRows } from "../../athena/athena.service";
import { receiptEvidence } from "./mappingReceipts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { pool } from "../../../config/db";
import {
  approveMapping,
  failMappingRun,
  finishMappingRun,
  listMappingRuns,
  getReviewObservation,
  MappingReviewError,
  startMappingRun,
} from "./mappingIngestion";
import {
  pairKey,
  proposeMappings,
  selectorOwners,
  totalsConfirm,
  validateReport,
  type Candidate,
  type PMixProduct,
} from "./mappingCandidates";
import { findXformityRules } from "./xformityRegistry";

const product = (code: string, name: string): PMixProduct => ({
  code,
  name,
  quantity: 1,
  netSales: 2.4,
});
const biscuit = product("7001", "TNS Biscuit");
const bread = { itemId: "7001", buttonName: "Biscuit" };
const rules = findXformityRules();

test("automatic evidence requires an unshared code, unique compatible button and matching nonzero quantity and net", () => {
  const owned = selectorOwners(rules, []);
  assert.ok(owned({ itemId: "4578", buttonName: "BlueberryMuffin" })); // package
  assert.ok(owned({ itemId: "4024", buttonName: "FullShotAlmondSyrup" })); // portion
  assert.ok(owned({ itemId: "4128", buttonName: "Another label" })); // default
  const propose = (products: PMixProduct[], buttons: Candidate[]) =>
    proposeMappings(products, buttons, owned, new Set());
  assert.deepEqual(propose([biscuit], [bread])[0].verify, bread);
  for (const cases of [
    propose([biscuit], [{ ...bread, itemId: "9901" }]),
    propose([biscuit], [{ ...bread, buttonName: "Large Biscuit" }]),
    propose([biscuit], [bread, { ...bread, itemId: "9901" }]),
    propose([biscuit, product("9900", "Biscuit")], [bread]),
    propose([{ ...biscuit, quantity: 0 }], [bread]),
  ])
    assert.equal(cases[0].verify, undefined);
  assert.equal(
    totalsConfirm(biscuit, { ...bread, quantity: 1, netSalesCents: 239 }),
    false,
  );
  assert.equal(
    totalsConfirm(biscuit, { ...bread, quantity: 2, netSalesCents: 240 }),
    false,
  );
  assert.equal(
    totalsConfirm(biscuit, { ...bread, quantity: 1, netSalesCents: 240 }),
    true,
  );
  assert.throws(() => validateReport([biscuit, biscuit]), /duplicate/);
});

test("same-day product totals require complete chain and receipt coverage", async (t) => {
  const date = "2026-11-19";
  const ledger = [
    {
      store_key: "023",
      business_date: date,
      trans_count: 1,
      net_sales: "2.40",
    },
    { store_key: "044", business_date: date, trans_count: 0, net_sales: "0" },
  ];
  t.mock.method(pool, "query", async () => ({ rows: ledger }));
  const coverage = {
    row_type: "coverage",
    store_id: "23",
    business_date: date,
    check_count: "1",
    item_check_count: "1",
    source_conflict: "0",
  };
  const item = {
    row_type: "item",
    store_id: "23",
    business_date: date,
    selection_index: "0",
    quantity: "1",
    net_sales_cents: "240",
    quantity_review_checks: "0",
    net_review_checks: "0",
  };
  const query: typeof streamAthenaQueryRows = async (sql, pages) => {
    assert.match(sql, /latest_source_checks/);
    await pages([coverage, item]);
    return { queryExecutionId: "fixture", rowCount: 2, dataScannedBytes: null };
  };
  const compare = (sites: number[]) =>
    receiptEvidence(date, date, [bread], new Set(sites), query);
  assert.equal((await compare([23])).get(pairKey(bread))?.netSalesCents, 240);
  assert.equal((await compare([23, 999])).size, 0);
  ledger[1].trans_count = 1;
  assert.equal((await compare([23])).size, 0);
  ledger[1].trans_count = 0;
  item.net_review_checks = "1";
  assert.equal((await compare([23])).size, 0);
});

const noLocalPG =
  process.getuid?.() === 0 ||
  ["initdb", "pg_ctl"].some(
    (b) => spawnSync(b, ["--version"], { stdio: "ignore" }).status !== 0,
  );
test(
  "per-run claims, late receipt replay, contested pairs and reviewed publications",
  {
    skip: noLocalPG
      ? "Requires local PostgreSQL tools and a non-root user"
      : false,
  },
  async (t) => {
    const dir = mkdtempSync("/tmp/mapping-test-");
    const data = path.join(dir, "pg");
    const ctl = (...args: string[]) =>
      execFileSync("pg_ctl", ["-D", data, ...args], { stdio: "pipe" });
    const db = new Pool({
      host: dir,
      port: 54679,
      user: "mapping_test",
      database: "postgres",
    });
    let started = false;
    try {
      execFileSync(
        "initdb",
        ["-D", data, "-A", "trust", "-U", "mapping_test", "--encoding=UTF8"],
        { stdio: "pipe" },
      );
      ctl(
        "-l",
        path.join(dir, "log"),
        "-o",
        `-k ${dir} -p 54679 -c listen_addresses=''`,
        "-w",
        "start",
      );
      started = true;
      t.mock.method(pool, "connect", db.connect.bind(db));
      t.mock.method(pool, "query", db.query.bind(db));
      await db.query(`CREATE SCHEMA serving;
      CREATE TABLE public.plum_ingestion_runs(id bigint PRIMARY KEY,brand_key text,target_busi_date date,status text);
      INSERT INTO public.plum_ingestion_runs
      SELECT n,'dunn_brothers',date '2026-12-01'+n,'succeeded' FROM generate_series(1,9)n`);
      await db.query(
        readFileSync(
          path.resolve(
            __dirname,
            "../../../migrations/0084_dunn_item_mapping_runs.sql",
          ),
          "utf8",
        ),
      );
      await db.query(`INSERT INTO serving.dunn_xformity_item_mappings
        (code,name,plum_item_id,plum_button_name,approved_by) VALUES
        ('777001','Previous biscuit','2318','PreviousBiscuit','legacy-reviewer')`);
      await db.query(
        readFileSync(
          path.resolve(
            __dirname,
            "../../../migrations/0085_dunn_item_mapping_pairs.sql",
          ),
          "utf8",
        ),
      );
      assert.deepEqual(
        (
          await db.query(
            "SELECT code,name,plum_item_id,plum_button_name,approved_by FROM serving.dunn_xformity_item_mappings JOIN serving.dunn_xformity_item_mapping_pairs USING(code)",
          )
        ).rows,
        [
          {
            code: "777001",
            name: "Previous biscuit",
            plum_item_id: "2318",
            plum_button_name: "PreviousBiscuit",
            approved_by: "legacy-reviewer",
          },
        ],
      );
      await db.query(`CREATE TABLE serving.item_catalog (brand_key text,pos_item_id text,exact_name text,observed_days int);
        INSERT INTO serving.item_catalog VALUES
        ('dunn_brothers','99881','Alpine Slice Small',1),
        ('dunn_brothers','99881','Alpine Slice Two',2),
        ('other','99882','AlpineSlice',2),
        ('dunn_brothers','99883','AlpineSlice',0)`);
      let seen: Candidate[] = [];
      const dates: string[] = [];
      const getReceipts = {
        receiptButtons: async (date: string) => {
          dates.push(date);
          return { buttons: seen, sites: new Set([23]) };
        },
        receiptEvidence: async (
          _date: string,
          _through: string,
          candidates: Candidate[],
        ) =>
          new Map(
            candidates.map((c) => [
              pairKey(c),
              { ...c, quantity: 1, netSalesCents: 240 },
            ]),
          ),
      };
      const first = await startMappingRun(1);
      assert.ok(first);
      assert.equal(await startMappingRun(1), null);
      await finishMappingRun(1, "2026-12-02", [biscuit], first, getReceipts);
      assert.equal((await listMappingRuns(1, [1]))[0].waitingCount, 1);
      assert.equal(await startMappingRun(1), null);
      const second = await startMappingRun(2);
      assert.ok(second);
      seen = [bread];
      await finishMappingRun(2, "2026-12-03", [], second, getReceipts);
      assert.deepEqual(dates, ["2026-12-02", "2026-12-02"]);
      assert.equal((await listMappingRuns(2))[1].mappedCount, 1);
      const manualCode = "99981";
      const p = product(manualCode, "Alpine Slice");
      seen = [{ itemId: "99880", buttonName: "AlpineSlice" }];
      const third = await startMappingRun(3);
      assert.ok(third);
      await finishMappingRun(
        3,
        "2026-12-04",
        [p, product("99982", "Alpine Slice")],
        third,
        getReceipts,
      );
      const older = (await listMappingRuns(1, [2])).find((r) => r.runId === 3);
      assert.equal(older?.reviewCount, 2);
      const suggested = { itemId: "99880", buttonName: "AlpineSlice" };
      const searched = { itemId: "99881", buttonName: "Alpine Slice Small" };
      for (const candidate of [
        { itemId: "99881", buttonName: "Wrong label" },
        { itemId: "99882", buttonName: "AlpineSlice" },
        { itemId: "99883", buttonName: "AlpineSlice" },
      ]) {
        await assert.rejects(
          approveMapping(3, manualCode, [suggested, candidate], "u1"),
          MappingReviewError,
        );
      }
      // The losing invalid choice must not publish even the valid first item.
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM serving.dunn_xformity_item_mappings WHERE code=$1",
            [manualCode],
          )
        ).rowCount,
        0,
      );
      await Promise.all([
        approveMapping(3, manualCode, [suggested, searched], "u1"),
        approveMapping(3, manualCode, [searched, suggested, searched], "u1"),
      ]);
      assert.deepEqual(
        (
          await db.query(
            "SELECT plum_item_id AS id, plum_button_name AS name FROM serving.dunn_xformity_item_mapping_pairs WHERE code=$1 ORDER BY 1",
            [manualCode],
          )
        ).rows,
        [
          { id: suggested.itemId, name: suggested.buttonName },
          { id: searched.itemId, name: searched.buttonName },
        ],
      );
      await assert.rejects(
        approveMapping(3, manualCode, [suggested], "u2"),
        MappingReviewError,
      );
      await assert.rejects(
        approveMapping(3, "99982", [suggested], "u2"),
        MappingReviewError,
      );
      assert.deepEqual(
        (await listMappingRuns(1, [3]))[0].items.map((i) => i.status),
        ["mapped", "waiting"],
      );
      // Waiting has no unclaimed suggestions and can still use catalogue search.
      await approveMapping(
        3,
        "99982",
        [{ itemId: "99881", buttonName: "Alpine Slice Two" }],
        "u2",
      );
      assert.equal((await listMappingRuns(1, [3]))[0].mappedCount, 2);
      assert.equal(
        (
          await db.query(
            "SELECT count(*) AS n FROM serving.dunn_xformity_item_mappings",
          )
        ).rows[0].n,
        "4",
      );
      await db.query(
        "UPDATE public.plum_ingestion_runs SET status='running' WHERE id=4",
      );
      const stale = await startMappingRun(4);
      assert.ok(stale);
      await db.query(
        "UPDATE serving.dunn_item_mapping_runs SET started_at=now()-interval '3 hours' WHERE run_id=4",
      );
      const fifth = await startMappingRun(5);
      assert.ok(fifth);
      assert.equal(
        (await listMappingRuns(1, [4])).find((r) => r.runId === 4)?.status,
        "failed",
      );
      const next = await startMappingRun(4);
      assert.ok(next);
      await failMappingRun(4, "obsolete failure", stale);
      await assert.rejects(
        finishMappingRun(4, "2026-12-05", [], stale, getReceipts),
        /claim/,
      );
      assert.equal(
        (await listMappingRuns(1, [4])).find((r) => r.runId === 4)?.status,
        "running",
      );
      await finishMappingRun(4, "2026-12-05", [], next, getReceipts);
      const oneOff = product("99990", "Jasmine Cake");
      const unavailable = {
        ...getReceipts,
        receiptButtons: async () => {
          throw new Error("Athena unavailable");
        },
      };
      await assert.rejects(
        finishMappingRun(5, "2026-12-06", [oneOff], fifth, unavailable),
        /Athena unavailable/,
      );
      await failMappingRun(5, "Athena unavailable", fifth);
      const sixth = await startMappingRun(6);
      assert.ok(sixth);
      await finishMappingRun(6, "2026-12-07", [], sixth, unavailable);
      assert.equal(
        (await listMappingRuns(1, [6])).find((r) => r.runId === 6)?.status,
        "complete",
      );
      const seventh = await startMappingRun(7);
      assert.ok(seventh);
      seen = [{ itemId: oneOff.code, buttonName: "JasmineCake" }];
      await finishMappingRun(7, "2026-12-08", [oneOff], seventh, getReceipts);
      const recovered = await listMappingRuns(7);
      assert.equal(recovered.find((r) => r.runId === 5)?.status, "complete");
      assert.equal(recovered.find((r) => r.runId === 5)?.mappedCount, 0);
      assert.equal(recovered.find((r) => r.runId === 7)?.mappedCount, 1);
      const cake = product("99993", "Festival Cake");
      seen = [{ itemId: "9211", buttonName: "FestivalCake" }];
      for (const [id, date] of [
        [8, "2026-12-09"],
        [9, "2026-12-10"],
      ] as const) {
        const claim = await startMappingRun(id);
        assert.ok(claim);
        await finishMappingRun(id, date, [cake], claim, getReceipts);
      }
      assert.equal(await getReviewObservation(8, cake.code), null);
      await assert.rejects(
        approveMapping(8, cake.code, seen, "u1"),
        MappingReviewError,
      );
      assert.deepEqual(await getReviewObservation(9, cake.code), {
        name: cake.name,
        businessDate: "2026-12-10",
        quantity: 1,
        netSalesCents: 240,
        candidates: seen,
      });
      await approveMapping(9, cake.code, seen, "u1");
      assert.equal(await getReviewObservation(9, cake.code), null);
    } finally {
      await db.end();
      if (started) ctl("-m", "immediate", "-w", "stop");
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
