import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnHotColdClassificationSql,
  buildDunnHotColdRawExtractSql,
  buildDunnHotColdReadinessSql,
  dunnHotColdSourceThroughDate,
} from "./dunnHotColdAthena.service";

test("raw range extraction is rules-independent and Iceberg-partition pruned", () => {
  const sql = buildDunnHotColdRawExtractSql(
    "2025-12-29",
    "2026-01-11",
    "2026-02-10",
  );
  assert.doesNotMatch(sql, /yyyymm/);
  assert.match(sql, /FROM gcp_bronze\.plum_checks_canonical c/);
  assert.match(sql, /FROM gcp_bronze\.plum_items_canonical i/);
  assert.equal((sql.match(/restaurant = 'dunn_brothers'/g) ?? []).length, 2);
  assert.equal(
    (sql.match(/dt BETWEEN '2025-12-29' AND '2026-02-10'/g) ?? []).length,
    2,
  );
  assert.match(
    sql,
    /CAST\(busi_date AS date\) BETWEEN DATE '2025-12-29' AND DATE '2026-01-11'/,
  );
  assert.match(sql, /check_num/);
  assert.match(sql, /order_num/);
  assert.match(sql, /timeslip_id/);
  assert.match(sql, /item_jn/);
  assert.match(sql, /'\$\.pjn'/);
  assert.doesNotMatch(sql, /rules \(/);
});

test("source partitions extend through extraction day for late corrections", () => {
  assert.equal(
    dunnHotColdSourceThroughDate(
      "2026-09-20",
      new Date("2026-09-21T12:00:00.000Z"),
    ),
    "2026-09-21",
  );
  assert.equal(
    dunnHotColdSourceThroughDate(
      "2026-09-22",
      new Date("2026-09-21T12:00:00.000Z"),
    ),
    "2026-09-22",
  );
  assert.throws(
    () =>
      buildDunnHotColdRawExtractSql("2026-08-10", "2026-08-16", "2026-08-15"),
    /sourceThroughDate/,
  );
});

test("latest source selection ranks checks before filtering and joins the exact source", () => {
  const sql = buildDunnHotColdRawExtractSql(
    "2026-08-10",
    "2026-08-16",
    "2026-09-16",
  );
  const rankedChecks = sql.slice(
    sql.indexOf("ranked_source_checks AS"),
    sql.indexOf("latest_source_checks AS"),
  );
  assert.match(rankedChecks, /ROW_NUMBER\(\) OVER/);
  assert.doesNotMatch(rankedChecks, /check_status = 'Closed'/);
  assert.ok(rankedChecks.includes("'.*/(\\d{4}-\\d{2}-\\d{2})/[^/]+$'"));
  assert.equal(rankedChecks.includes("'.*/(\\\\d{4}"), false);
  assert.match(sql, /i\.source_key = c\.check_source_key/);
  assert.ok(
    sql.indexOf("WHERE check_status = 'Closed'") >
      sql.indexOf("latest_source_items AS"),
  );
});

test("hot/cold SQL keys a physical item by store, date, receipt fields, and JN", () => {
  const sql = buildDunnHotColdClassificationSql({
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    sourceThroughDate: "2026-09-16",
    rules: [],
  });
  assert.match(sql, /site_id/);
  assert.match(sql, /site_id AS varchar\)\) = '1601' THEN 160/);
  assert.match(sql, /busi_date/);
  assert.match(sql, /check_num/);
  assert.match(sql, /order_num/);
  assert.match(sql, /timeslip_id/);
  assert.match(sql, /item_jn/);
  assert.match(sql, /DENSE_RANK\(\) OVER/);
  assert.equal(
    (sql.match(/dt BETWEEN '2026-08-10' AND '2026-09-16'/g) ?? []).length,
    2,
  );
  assert.match(sql, /SELECT DISTINCT \*/);
  assert.match(sql, /physical_row_rank = 1[\s\S]*item_jn IS NOT NULL/);
  assert.match(
    sql,
    /PARTITION BY\s*store_id_num,\s*business_date,\s*check_num_key,\s*order_num_key,\s*timeslip_id_key,\s*item_jn/,
  );
  assert.match(
    sql,
    /CONCAT\(\s*COALESCE\(CAST\(store_id_num AS varchar\), ''\)/,
  );
  assert.match(sql, /m\.parent_jn = p\.item_jn/);
  assert.doesNotMatch(sql, /amount AS bigint\), 0\) >= 0/);
});

test("canonical store aliases share one physical item key", () => {
  const classificationSql = buildDunnHotColdClassificationSql({
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    sourceThroughDate: "2026-09-16",
    rules: [],
  });
  const readinessSql = buildDunnHotColdReadinessSql(
    "2026-08-10",
    "2026-08-16",
    "2026-09-16",
  );

  for (const sql of [classificationSql, readinessSql]) {
    assert.match(sql, /site_id AS varchar\)\) = '1601' THEN 160/);
    assert.match(sql, /'\^new\[0-9\]\+\$'/);
    assert.match(
      sql,
      /PARTITION BY\s*store_id_num,\s*business_date,\s*check_num_key,\s*order_num_key,\s*timeslip_id_key,/,
    );
    const partition = sql.match(
      /DENSE_RANK\(\) OVER \(\s*PARTITION BY[\s\S]*?ORDER BY source_ingested_at DESC NULLS LAST/,
    )?.[0];
    assert.ok(partition);
    assert.doesNotMatch(partition, /site_id/);
  }
  assert.match(classificationSql, /'hotorsteamed'/);

  assert.match(
    readinessSql,
    /GROUP BY\s*store_id_num,\s*business_date,\s*check_num_key,\s*order_num_key,\s*timeslip_id_key,\s*item_jn_key/,
  );
  assert.doesNotMatch(readinessSql, /site_id_key/);
});

test("source dedupe keeps all conflicting latest payloads visible to validation", () => {
  const sql = buildDunnHotColdReadinessSql("2026-08-10", "2026-08-16");

  // Dense rank chooses the newest ingestion without arbitrarily selecting one
  // row when multiple payloads share that newest timestamp.
  assert.match(sql, /DENSE_RANK\(\) OVER/);
  assert.match(sql, /ORDER BY source_ingested_at DESC NULLS LAST/);
  // Exact copies collapse, while distinct payloads for the same physical key
  // remain and are counted as a blocking source conflict.
  assert.match(sql, /latest_distinct_source AS \([\s\S]*SELECT DISTINCT/);
  assert.match(
    sql,
    /conflicting_physical_keys AS \([\s\S]*HAVING COUNT\(\*\) > 1/,
  );
  assert.match(sql, /WHERE item_jn_key IS NOT NULL[\s\S]*store_id_num > 0/);
  assert.match(sql, /source_conflicting_physical_key_count/);
});

test("zero-JN sentinel copies are removed only when an exact real-JN row exists", () => {
  const classificationSql = buildDunnHotColdClassificationSql({
    startDate: "2026-05-25",
    endDate: "2026-05-31",
    rules: [],
  });
  const readinessSql = buildDunnHotColdReadinessSql("2026-05-25", "2026-05-31");

  for (const sql of [classificationSql, readinessSql]) {
    assert.match(sql, /candidate\.item_jn(?:_key)? = '0'/);
    assert.match(sql, /real_item\.item_jn(?:_key)? <> '0'/);
    assert.match(
      sql,
      /real_item\.parent_jn IS NOT DISTINCT FROM candidate\.parent_jn/,
    );
    assert.match(sql, /real_item\.item_id = candidate\.item_id/);
    assert.match(sql, /real_item\.quantity = candidate\.quantity/);
    assert.match(
      sql,
      /real_item\.net_sales_cents = candidate\.net_sales_cents/,
    );
  }
});

test("explicit temperature modifiers precede the exact product rule", () => {
  const sql = buildDunnHotColdClassificationSql({
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    rules: [
      {
        itemId: "3458",
        buttonName: "LHoneySpicedLatte",
        drinkName: "Honey Spiced Latte",
        classification: "variable",
      },
    ],
  });
  const iced = sql.indexOf("WHEN f.has_iced = 1 THEN 'cold'");
  const fixed = sql.indexOf("WHEN r.rule_classification IN ('hot', 'cold')");
  assert.ok(iced > -1 && fixed > iced);
  assert.match(sql, /conflicting_modifiers/);
  assert.match(sql, /variable_missing_modifier/);
  assert.match(sql, /'3458', 'lhoneyspicedlatte'/);
});

test("rules are escaped before interpolation", () => {
  const sql = buildDunnHotColdClassificationSql({
    startDate: "2026-08-10",
    endDate: "2026-08-16",
    rules: [
      {
        itemId: "1",
        buttonName: "Kid's Cocoa",
        drinkName: "Kid's Cocoa",
        classification: "hot",
      },
    ],
  });
  assert.match(sql, /kid''s cocoa/);
  assert.match(sql, /Kid''s Cocoa/);
});
