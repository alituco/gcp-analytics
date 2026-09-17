import assert from "node:assert/strict";
import test from "node:test";
import type { Run } from "../api/types";
import { scrapeSummary } from "./scrapeSummary";

const run = (changes: Partial<Run>): Run => ({
  id: "1",
  status: "succeeded",
  startDate: "2026-09-01",
  endDate: "2026-09-07",
  trigger: "manual",
  paymentCount: 2,
  completedPayments: 2,
  orderCount: 3,
  error: null,
  createdAt: "2026-09-08T12:00:00Z",
  startedAt: null,
  finishedAt: null,
  dryRun: false,
  notBefore: null,
  scheduleTimezone: null,
  result: null,
  ...changes,
});
test("newer dry runs and queued jobs do not replace the last scrape", () => {
  const actual = run({});
  const input = [
    run({ dryRun: true, createdAt: "2026-09-10T12:00:00Z" }),
    run({ status: "queued", createdAt: "2026-09-09T12:00:00Z" }),
    actual,
  ];
  assert.equal(scrapeSummary(input).last, actual);
  assert.equal(input[0].dryRun, true);
});
test("latest failed scrape remains visible instead of an older success", () => {
  const failed = run({ status: "failed", createdAt: "2026-09-09T12:00:00Z" });
  assert.equal(scrapeSummary([run({}), failed]).last, failed);
});
test("next queued scrape uses due time and excludes dry runs", () => {
  const soon = run({ status: "queued", notBefore: "2026-09-10T12:00:00Z" });
  assert.equal(
    scrapeSummary([
      run({ status: "queued", notBefore: "2026-09-11T12:00:00Z" }),
      run({ status: "queued", dryRun: true }),
      soon,
    ]).queued,
    soon,
  );
});
test("no scrape is reported before a real run exists", () => {
  assert.equal(scrapeSummary([run({ dryRun: true })]).last, undefined);
  assert.deepEqual(scrapeSummary([]), { last: undefined, queued: undefined });
});
