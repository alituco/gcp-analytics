import assert from "node:assert/strict";
import test from "node:test";

import {
  dunnHotColdSchedulePlan,
  listDunnHotColdScheduledWeeksDue,
} from "./scheduler.service";
import { pool } from "../../../config/db";
import type { QueryConfig } from "pg";

test("daily 06:00 Central boundary advances only after its scheduled time", () => {
  const before = dunnHotColdSchedulePlan(new Date("2026-09-22T10:59:00Z"));
  assert.equal(before.scheduleDate, "2026-09-21");
  assert.equal(before.dataThrough, "2026-09-20");
  assert.equal(before.weekStarts.length, 1);
  assert.equal(before.weekStarts[0], "2026-09-14");
  const after = dunnHotColdSchedulePlan(new Date("2026-09-22T11:00:00Z"));
  assert.equal(after.scheduleDate, "2026-09-22");
  assert.equal(after.dataThrough, "2026-09-21");
  assert.deepEqual(after.weekStarts, ["2026-09-21", "2026-09-14"]);
  assert.equal(after.correctionScheduleDate, "2026-09-22");
  assert.deepEqual(after.correctionWeekStarts, [
    "2026-09-14",
    "2026-09-07",
    "2026-08-31",
    "2026-08-24",
    "2026-08-17",
    "2026-08-10",
  ]);
});

test("a Wednesday restart catches up Wednesday's WTD and correction window", () => {
  const plan = dunnHotColdSchedulePlan(new Date("2026-09-23T18:00:00Z"));
  assert.equal(plan.scheduleDate, "2026-09-23");
  assert.equal(plan.dataThrough, "2026-09-22");
  assert.equal(plan.weekStarts[0], "2026-09-21");
  assert.equal(plan.weekStarts.length, 2);
  assert.equal(plan.correctionScheduleDate, "2026-09-22");
  assert.equal(plan.correctionWeekStarts.length, 6);
});

test("Monday refresh completes the previous week without fabricating current WTD", () => {
  const plan = dunnHotColdSchedulePlan(new Date("2026-09-28T18:00:00Z"));
  assert.equal(plan.scheduleDate, "2026-09-28");
  assert.equal(plan.dataThrough, "2026-09-27");
  assert.equal(plan.weekStarts[0], "2026-09-21");
  assert.equal(plan.weekStarts.length, 1);
});

test("daily boundary follows Central standard time and daylight-saving changes", () => {
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-01-20T11:59:00Z")).scheduleDate,
    "2026-01-19",
  );
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-01-20T12:00:00Z")).scheduleDate,
    "2026-01-20",
  );
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-03-08T10:59:00Z")).scheduleDate,
    "2026-03-07",
  );
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-03-08T11:00:00Z")).scheduleDate,
    "2026-03-08",
  );
});

test("daily lookup retries unfinished Tuesday corrections without rebuilding completed ones", async (t) => {
  const plan = dunnHotColdSchedulePlan(new Date("2026-09-23T18:00:00Z"));
  let missingCorrection = true;
  const boundaries: unknown[] = [];
  t.mock.method(
    pool,
    "query",
    async (_query: string | QueryConfig, values?: unknown[]) => {
      boundaries.push(values?.[1]);
      const rows =
        values?.[1] === "2026-09-23"
          ? [{ week_start: "2026-09-21" }]
          : missingCorrection
            ? [{ week_start: "2026-08-10" }]
            : [];
      return { rows, rowCount: rows.length } as never;
    },
  );
  assert.deepEqual(await listDunnHotColdScheduledWeeksDue(plan), [
    "2026-09-21",
    "2026-08-10",
  ]);
  assert.deepEqual(boundaries, ["2026-09-23", "2026-09-22"]);
  missingCorrection = false;
  assert.deepEqual(await listDunnHotColdScheduledWeeksDue(plan), [
    "2026-09-21",
  ]);
});
