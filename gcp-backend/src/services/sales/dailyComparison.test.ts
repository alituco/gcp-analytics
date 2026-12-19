import assert from "node:assert/strict";
import test from "node:test";
import {
  compareStore,
  comparisonWindow,
  completedThrough,
  type StoreInput,
} from "./dailyComparison";
import { mooyahComparisons } from "./comparableHorizons";

const date = (i: number, prior = false) =>
  new Date(Date.UTC(2026, 10, 18 + i - (prior ? 364 : 0)))
    .toISOString()
    .slice(0, 10);
const value = { netCents: 1350, checks: 2 };
const rows = (days: number[], prev = false) =>
  new Map(days.map((d) => [date(d, prev), value]));
function store(now: number[], prior: number[]): StoreInput {
  return {
    storeKey: "1",
    current: rows(now),
    prior: rows(prior, true),
    authorized: () => true,
  };
}
const all = Array.from({ length: 11 }, (_, i) => i);
const run = (input: StoreInput, first = 0, last = 10, through = 20) =>
  compareStore(
    comparisonWindow(date(first), date(last), date(through)),
    input,
    {},
  );

test("only positive sales start history, even with earlier checks, refunds and gaps", () => {
  const s = store(all, [0, 2, 3, 5, 6, 8, 9]);
  s.prior.set(date(0, true), { netCents: 0, checks: 0 });
  s.prior.set(date(2, true), { netCents: -300, checks: 1 });
  s.prior.set(date(3, true), { netCents: 0, checks: 3 });
  s.prior.set(date(6, true), { netCents: 0, checks: 0 });
  s.prior.set(date(8, true), { netCents: -100, checks: 1 });
  const result = run(s, 0, 9);
  assert.deepEqual(
    result.map((p) => p.date),
    [5, 6, 7, 8, 9].map((n) => date(n)),
  );
  assert.deepEqual(
    result.map((p) => p.priorNetCents),
    [1350, 0, 0, -100, 1350],
  );
  assert.deepEqual(run(s, 0, 4), []);
  assert.deepEqual(run(store(all, [])), []);
});

test("a prior zero needs an authorized sale, which can predate the six-day context", () => {
  const s = store(all, []);
  s.prior.set(date(0, true), { netCents: 0, checks: 3 });
  assert.deepEqual(run(s, 0, 0), []);
  s.prior.set(date(-40, true), value);
  s.authorized = (d) => d !== date(-40, true);
  assert.deepEqual(run(s, 0, 0), []);
  s.authorized = () => true;
  assert.equal(run(s, 0, 0)[0].priorChecks, 3);
  s.prior.delete(date(-40, true));
  s.firstPositiveDate = date(-40, true);
  assert.equal(run(s, 0, 0)[0].priorNetCents, 0);
  s.current.set(date(0), { netCents: 0, checks: 0 });
  assert.equal(run(s, 0, 0)[0].netCents, 0);
});

for (const previous of [false, true]) {
  test(`six missing dates are zero; seven or more disappear in full including across a 1D boundary (${previous ? "LY" : "current"})`, () => {
    for (const count of [1, 6, 7, 8]) {
      const withGap = all.filter((i) => i === 0 || i > count);
      const s = previous ? store(all, withGap) : store(withGap, all);
      const month = run(s);
      assert.equal(month.length, all.length - (count >= 7 ? count : 0));
      for (let i = 1; i <= count; i++) {
        const one = run(s, i, i);
        assert.deepEqual(
          one,
          month.filter((p) => p.date === date(i)),
        );
        if (count >= 7) assert.equal(one.length, 0);
        else {
          assert.equal(one[0][previous ? "priorNetCents" : "netCents"], 0);
          assert.equal(one[0][previous ? "priorChecks" : "checks"], 0);
          assert.equal(one[0][previous ? "netCents" : "priorNetCents"], 1350);
        }
      }
      assert.equal(
        month.find((p) => p.date === date(count + 1))?.netCents,
        1350,
      );
    }
  });
}
test("a gap still in progress changes the whole run on the seventh completed day", () => {
  const s = store([0], all);
  assert.equal(run(s, 0, 6, 6).length, 7);
  assert.equal(run(s, 0, 7, 7).length, 1);
  assert.equal(run(s, 1, 1, 7).length, 0);
  assert.equal(run(s, 1, 1, 6).length, 1);
  assert.equal(
    completedThrough(new Date("2026-12-18T16:59:59Z")),
    "2026-12-16",
  );
  assert.equal(
    completedThrough(new Date("2026-12-18T17:00:00Z")),
    "2026-12-17",
  );
  assert.equal(
    completedThrough(new Date("2026-07-10T16:00:00Z")),
    "2026-07-09",
  );
});
test("a verified closure can count zero during a long gap and never replaces a real observation", () => {
  const s = store([0, 10], all);
  const result = compareStore(
    comparisonWindow(date(0), date(10), date(20)),
    s,
    { closedDates: [date(0), date(1)] },
  );
  assert.deepEqual(
    result.map((d) => d.netCents),
    [1350, 0, 1350],
  );
});
test("no filling across dates outside ownership", () => {
  const s = store([0, 5], all);
  s.authorized = (d, prior) => prior || d !== date(2);
  assert.deepEqual(
    run(s, 0, 5).map((p) => p.date),
    [date(0), date(5)],
  );
});
test("MOOYAH compares a zero day only for the store already selling before the lookback", () => {
  const current = [1, 2].map((storeId) => ({ storeId, date: date(0) }));
  const prior = [1, 2].map((storeId) => ({ storeId, date: date(0, true) }));
  const { dailyComparisons } = mooyahComparisons({
    start: date(0),
    date: date(0),
    stores: [1, 2].map((id) => ({ id, storeKey: String(id) })),
    expected: current,
    days: current.map((row) => ({ ...row, ...value })),
    comparison: {
      expected: prior,
      days: prior.map((row) => ({ ...row, netCents: 0, checks: 3 })),
    },
    comparisonStarts: [{ storeId: 2, date: date(-90, true) }],
  });
  assert.deepEqual(dailyComparisons, [
    { ...current[1], ...value, priorNetCents: 0, priorChecks: 3 },
  ]);
});

test("MOOYAH uses both scoped edges for a one-day lookback and does not expose those amounts", () => {
  const storeId = 42;
  const current = { storeId, date: date(1) };
  const prior = { storeId, date: date(1, true) };
  const report = {
    start: current.date,
    date: current.date,
    stores: [{ id: storeId, storeKey: "042" }],
    expected: [current],
    days: [],
    comparison: { expected: [prior], days: [{ ...prior, ...value }] },
    comparisonEdges: [0, 2, 3, 4, 5, 6, 7].map((i) => ({
      storeId,
      previous: false,
      date: date(i),
      observed: i === 0 || i === 7,
    })),
  };
  const pairs = () => mooyahComparisons(report).dailyComparisons;
  assert.deepEqual(pairs(), [
    {
      storeId,
      date: current.date,
      netCents: 0,
      checks: 0,
      priorNetCents: 1350,
      priorChecks: 2,
    },
  ]);
  report.comparisonEdges[6].observed = false;
  assert.deepEqual(pairs(), []);
});
