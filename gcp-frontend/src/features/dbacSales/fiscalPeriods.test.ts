import test from "node:test";
import assert from "node:assert/strict";
import {
  fiscalRange,
  matchingFiscalPeriod,
  type FiscalPeriod,
} from "./fiscalPeriods";
import { salesQuery } from "./utils";
const period: FiscalPeriod = {
  key: "2026-P8",
  year: 2026,
  number: 8,
  start: "2026-08-10",
  end: "2026-09-06",
};

test("period selections cap only open periods and recognize exact custom period dates", () => {
  assert.deepEqual(fiscalRange(period, "2026-10-07"), {
    start: period.start,
    end: period.end,
    fiscalPeriod: period.key,
  });
  assert.equal(fiscalRange(period, "2026-08-12").end, "2026-08-12");
  assert.equal(matchingFiscalPeriod([period], period)?.key, "2026-P8");
  assert.equal(
    matchingFiscalPeriod([period], { start: "2026-08-11", end: period.end }),
    undefined,
  );
});

test("fiscal selection participates in request/cache identity independently of date and payment basis", () => {
  const filters = {
    start: period.start,
    end: period.end,
    comparison: "yoy" as const,
    source: "all" as const,
    payments: [],
    dateBasis: "invoice" as const,
  };
  const custom = salesQuery(filters),
    fiscal = salesQuery({ ...filters, fiscalPeriod: period.key });
  assert.notEqual(custom.toString(), fiscal.toString());
  assert.equal(fiscal.get("fiscalPeriod"), period.key);
  assert.equal(fiscal.get("dateBasis"), "invoice");
  assert.equal(fiscal.get("payments"), "");
});
