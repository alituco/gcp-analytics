import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { pool } from "../../config/db";
import {
  dashboardSource,
  useSharedSales,
  withSharedSales,
  type SalesBrand,
  type SalesView,
} from "./dashboardSources";

test("only the explicitly selected dashboard sees the shared reader across awaits", async () => {
  const isOn = () => useSharedSales("mooyah", "daily");
  await Promise.all([
    withSharedSales("mooyah", "daily", async () => {
      await Promise.resolve();
      assert.equal(isOn(), true);
      assert.equal(useSharedSales("mooyah", "weekly"), false);
      assert.equal(useSharedSales("rusty_taco", "daily"), false);
    }),
    Promise.resolve().then(() => assert.equal(isOn(), false)),
  ]);
  assert.equal(isOn(), false);
});

test("panel requests share one lookup, respect per-page rollback and default to original readers without schema", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let enabled = true;
  let missing = false;
  const query = t.mock.method(pool, "query", async () => {
    if (missing) throw Object.assign(new Error(), { code: "42P01" });
    return { rows: enabled ? [{ brand: "rusty_taco", view: "weekly" }] : [] };
  });
  const run = async (brand: SalesBrand, view: SalesView) => {
    let shared: boolean | undefined;
    await dashboardSource(brand, view)({} as Request, {} as Response, () => {
      shared = useSharedSales(brand, view);
    });
    return shared;
  };
  assert.deepEqual(
    await Promise.all([
      run("rusty_taco", "weekly"),
      run("rusty_taco", "hourly"),
      run("dunn_brothers", "weekly"),
    ]),
    [true, false, false],
  );
  assert.equal(query.mock.callCount(), 1);
  enabled = false;
  now += 10_000;
  assert.equal(await run("rusty_taco", "weekly"), false);
  enabled = true;
  now += 10_000;
  assert.equal(await run("rusty_taco", "weekly"), true);
  missing = true;
  now += 10_000;
  assert.equal(await run("rusty_taco", "weekly"), false);
  assert.equal(query.mock.callCount(), 4);
});
