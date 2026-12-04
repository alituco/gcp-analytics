import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("MOOYAH starts with scheduled runs off and discovers its stores at run time", () => {
  const sql = readFileSync(
    resolve(__dirname, "0083_mooyah_plum_sales.sql"),
    "utf8",
  );
  assert.match(
    sql,
    /'mooyah', false, '01:00', 'America\/Los_Angeles',\s+false,/,
  );
  assert.match(sql, /ON CONFLICT \(brand_key\) DO NOTHING/i);
  assert.doesNotMatch(
    sql,
    /INSERT INTO public\.(stores|plum_ingestion_store_configs)\b/i,
  );
});
