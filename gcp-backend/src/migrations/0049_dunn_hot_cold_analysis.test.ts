import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const sql = readFileSync(
  join(__dirname, "0049_dunn_hot_cold_analysis.sql"),
  "utf8",
);

test("hot/cold migration preserves versioned rules and atomic week publications", () => {
  assert.match(sql, /dunn_hot_cold_rule_sets/);
  assert.match(sql, /content_hash char\(64\)/);
  assert.match(sql, /UNIQUE \(rule_set_id, item_id, button_name_norm\)/);
  assert.match(sql, /dunn_hot_cold_refresh_runs_one_active_idx/);
  assert.match(sql, /serving\.dunn_hot_cold_weekly_item_v1/);
  assert.match(sql, /rule_snapshot_hash char\(64\)/);
  assert.match(sql, /resolved_temperature text NOT NULL/);
  assert.match(sql, /order_count integer NOT NULL/);
  assert.match(sql, /parent_line_count integer NOT NULL/);
  assert.match(sql, /parent_net_sales_cents bigint NOT NULL/);
  assert.match(sql, /modifier_net_sales_cents bigint NOT NULL/);
  assert.match(sql, /source_max_ingested_at timestamptz/);
  assert.doesNotMatch(
    sql,
    /serving\.dunn_hot_cold_weekly_item_v1[\s\S]*receipt_key text/,
  );
  assert.match(sql, /dunn_hot_cold_week_publications/);
  assert.match(sql, /week_end = week_start \+ 6/);
});
