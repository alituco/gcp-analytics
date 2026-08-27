import assert from "node:assert/strict";
import test from "node:test";

import { dunnDataExportTestUtils } from "./dunnDataExport.service";

test("Dunn daily sales export reads only canonical Neon serving data", () => {
  const sql = dunnDataExportTestUtils.servingRowsSql;

  assert.match(sql, /FROM serving\.fact_store_day d/);
  assert.match(sql, /JOIN public\.stores s/);
  assert.match(sql, /d\.business_date BETWEEN \$2::date AND \$3::date/);
  assert.match(sql, /= ANY\(\$4::int\[\]\)/);
  assert.doesNotMatch(sql, /gcp_(?:raw|bronze|silver)/i);
  assert.doesNotMatch(sql, /plum_daily_store_sales/i);
});
