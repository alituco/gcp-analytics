import assert from "node:assert/strict";
import test from "node:test";
import { adapterExecution } from "./adapterTestSupport";
import { runWithAccessExecution } from "./runtime";
import {
  accessScopeCacheKey,
  athenaAccessPredicate,
  compileScopedPostgresQuery,
  postgresAccessPredicate,
} from "./sqlScope";
import {
  hotColdAccessCoverage,
  hotColdAccessNotice,
  HotColdScopeUnavailableError,
  requireHotColdCompleteWeeks,
} from "./hotColdScope";

test("Postgres scopes bind one normalized relation and reuse it across UNION/denominator sources", () => {
  runWithAccessExecution(adapterExecution(), () => {
    const p = postgresAccessPredicate({
      store: "d.store_id",
      date: "d.business_date",
    });
    const q = postgresAccessPredicate({
      store: "q.store_id",
      date: "q.business_date",
    });
    const compiled = compileScopedPostgresQuery(
      "rusty_taco",
      `SELECT $1 WHERE ${p} OR ${q}`,
      [7],
    );
    assert.equal(compiled.values.length, 2);
    assert.equal(compiled.text.match(/\$2::jsonb/g)?.length, 2);
    assert(!compiled.text.includes("2026-11-03"));
    assert.deepEqual(JSON.parse(String(compiled.values[1])), [
      {
        store_id: 11,
        store_number: 1,
        store_key: "1",
        start_date: "2026-11-03",
        end_date: "2026-11-07",
      },
    ]);
    assert.match(compiled.text, /d.business_date < access_window.end_date/);
  });
});

test("legacy stays unscoped, but missing v2 brand scopes/predicates never fall back", () => {
  assert.equal(
    postgresAccessPredicate({ store: "d.store_id", date: "d.business_date" }),
    "TRUE",
  );
  assert.deepEqual(compileScopedPostgresQuery("rusty_taco", "SELECT $1", [3]), {
    text: "SELECT $1",
    values: [3],
  });
  runWithAccessExecution(adapterExecution(), () => {
    assert.throws(
      () => compileScopedPostgresQuery("rusty_taco", "SELECT * FROM facts"),
      /missing its source predicate/,
    );
    assert.throws(
      () => athenaAccessPredicate("dunn_brothers", { store: "store_id" }),
      /No authorized data scope/,
    );
    assert.throws(
      () => postgresAccessPredicate({ store: "d.id; DROP TABLE x" }),
      /Invalid scope column/,
    );
  });
});

test("Athena predicate uses server-owned identifiers/dates and empty scope denies", () => {
  runWithAccessExecution(adapterExecution(), () => {
    assert.equal(
      athenaAccessPredicate("rusty_taco", {
        store: "f.store_id_num",
        identity: "number",
        date: "f.business_date",
      }),
      "((f.store_id_num = 1 AND f.business_date >= DATE '2026-11-03' AND f.business_date < DATE '2026-11-07'))",
    );
  });
  runWithAccessExecution(adapterExecution("rusty_taco", []), () => {
    assert.equal(
      athenaAccessPredicate("rusty_taco", { store: "store_id" }),
      "FALSE",
    );
  });
  const malformed = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: "2026-11-03' OR TRUE", endDateExclusive: null },
  ]);
  assert.throws(
    () =>
      runWithAccessExecution(malformed, () =>
        athenaAccessPredicate("rusty_taco", { store: "id" }),
      ),
    /Invalid authorized SQL scope/,
  );
});

test("weekly aggregate predicate demands containment rather than overlap", () => {
  runWithAccessExecution(adapterExecution(), () => {
    const sql = postgresAccessPredicate({
      store: "f.store_id_num",
      identity: "number",
      date: "p.week_start",
      endDateExclusive: "p.week_start + 7",
    });
    assert.match(sql, /p.week_start >= access_window.start_date/);
    assert.match(sql, /\(p.week_start \+ 7\) <= access_window.end_date/);
    assert.match(
      athenaAccessPredicate("rusty_taco", {
        store: "f.store_id_num",
        identity: "number",
        date: "p.week_start",
        endDateExclusive: "p.week_start + 7",
      }),
      /date_add\('day', 7, p.week_start\)/,
    );
  });
});

test("numeric sources reject same-brand padded-key collisions instead of merging stable stores", () => {
  const value = adapterExecution();
  value.loaded.stores.push({
    ...value.loaded.stores[0],
    storeId: 13,
    storeKey: "001",
  });
  runWithAccessExecution(value, () => {
    const predicate = postgresAccessPredicate({
      store: "f.store_id_num",
      identity: "number",
      date: "f.business_date",
    });
    assert.throws(
      () =>
        compileScopedPostgresQuery("rusty_taco", `SELECT 1 WHERE ${predicate}`),
      /Ambiguous numeric store identity/,
    );
    assert.throws(
      () =>
        athenaAccessPredicate("rusty_taco", {
          store: "f.store_id_num",
          identity: "number",
        }),
      /Ambiguous numeric store identity/,
    );
    assert.doesNotThrow(() =>
      compileScopedPostgresQuery(
        "rusty_taco",
        `SELECT 1 WHERE ${postgresAccessPredicate({ store: "f.store_id", date: "f.business_date" })}`,
      ),
    );
  });
});

test("Hot/Cold refuses partial store-weeks and handles reacquisition gaps without duplicates", () => {
  const value = adapterExecution("dunn_brothers", [
    { storeId: 21, startDate: "2026-11-02", endDateExclusive: "2026-11-09" },
    { storeId: 21, startDate: "2026-11-16", endDateExclusive: "2026-11-23" },
    { storeId: 22, startDate: "2026-11-03", endDateExclusive: "2026-11-09" },
  ]);
  runWithAccessExecution(value, () => {
    assert.deepEqual(
      hotColdAccessCoverage([1, 2], "2026-11-02", "2026-11-02"),
      {
        policy: "complete_store_weeks",
        status: "unavailable",
        expectedStoreWeeks: 2,
        coveredStoreWeeks: 1,
        withheldStoreWeeks: 1,
      },
    );
    assert.throws(
      () => requireHotColdCompleteWeeks([1, 2], "2026-11-02", "2026-11-02"),
      HotColdScopeUnavailableError,
    );
    assert.equal(
      hotColdAccessCoverage([1], "2026-11-09", "2026-11-09")?.coveredStoreWeeks,
      0,
    );
    assert.doesNotThrow(() =>
      requireHotColdCompleteWeeks([1], "2026-11-16", "2026-11-16"),
    );
    assert.equal(hotColdAccessNotice()?.partialWeeksWithheld, true);
  });
});

test("parallel request chains retain distinct cache fingerprints and source windows", async () => {
  const one = adapterExecution();
  const two = adapterExecution("dunn_brothers");
  const result = await Promise.all(
    [one, two].map((value) =>
      runWithAccessExecution(value, async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        return accessScopeCacheKey(Object.keys(value.scopes)[0]);
      }),
    ),
  );
  assert.deepEqual(result, ["rusty_taco:fixture", "dunn_brothers:fixture"]);
  assert.equal(accessScopeCacheKey("rusty_taco"), "legacy");
});
