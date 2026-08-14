import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDunnLtoDailyFrequencySql,
  dunnLtoExportTestUtils,
} from "./dunnLtoExport.service";

test("normalizes replacement Dunn site IDs before grouping the LTO export", () => {
  const sql = buildDunnLtoDailyFrequencySql({
    startDate: "2026-06-01",
    endDate: "2026-08-12",
  });

  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /WHEN trim\(p\.site_id\) = '1601' THEN '160'/,
  );
  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /regexp_like\(lower\(trim\(p\.site_id\)\), '\^new\[0-9\]\+\$'\)/,
  );
  assert.match(
    dunnLtoExportTestUtils.canonicalStoreIdSql,
    /regexp_extract\(trim\(p\.site_id\), '\(\[0-9\]\+\)\$', 1\)/,
  );
  assert.match(sql, /AS canonical_store_id/);
  assert.match(sql, /p\.canonical_store_id AS store_id/);
  assert.match(sql, /GROUP BY\s+p\.busi_date,\s+p\.canonical_store_id,/);
  assert.doesNotMatch(sql, /p\.site_id AS store_id/);
});

test("retains exact LTO item ID and button-name matching", () => {
  const sql = buildDunnLtoDailyFrequencySql({
    startDate: "2026-06-01",
    endDate: "2026-06-30",
  });

  assert.match(sql, /CAST\(p\.item_id AS varchar\) = m\.item_id/);
  assert.match(sql, /p\.button_name = m\.button_name/);
});

test("rejects unsafe export dates", () => {
  assert.throws(() =>
    buildDunnLtoDailyFrequencySql({
      startDate: "2026-06-01' OR true",
      endDate: "2026-08-12",
    }),
  );
});
