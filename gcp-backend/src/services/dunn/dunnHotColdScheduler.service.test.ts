import assert from "node:assert/strict";
import test from "node:test";

import { dunnHotColdSchedulePlan } from "./dunnHotColdScheduler.service";

test("Tuesday before 06:00 Central still belongs to the prior schedule", () => {
  assert.deepEqual(
    dunnHotColdSchedulePlan(new Date("2026-09-22T10:59:00.000Z")),
    {
      scheduleDate: "2026-09-15",
      weekStarts: [
        "2026-09-07",
        "2026-08-31",
        "2026-08-24",
        "2026-08-17",
        "2026-08-10",
        "2026-08-03",
      ],
    },
  );
});

test("Tuesday at 06:00 Central advances to the new schedule", () => {
  assert.deepEqual(
    dunnHotColdSchedulePlan(new Date("2026-09-22T11:00:00.000Z")),
    {
      scheduleDate: "2026-09-22",
      weekStarts: [
        "2026-09-14",
        "2026-09-07",
        "2026-08-31",
        "2026-08-24",
        "2026-08-17",
        "2026-08-10",
      ],
    },
  );
});

test("a later restart catches up the latest Tuesday schedule", () => {
  assert.deepEqual(
    dunnHotColdSchedulePlan(new Date("2026-09-28T18:00:00.000Z")),
    {
      scheduleDate: "2026-09-22",
      weekStarts: [
        "2026-09-14",
        "2026-09-07",
        "2026-08-31",
        "2026-08-24",
        "2026-08-17",
        "2026-08-10",
      ],
    },
  );
});

test("the schedule boundary follows Central standard time", () => {
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-01-20T11:59:00.000Z")).scheduleDate,
    "2026-01-13",
  );
  assert.equal(
    dunnHotColdSchedulePlan(new Date("2026-01-20T12:00:00.000Z")).scheduleDate,
    "2026-01-20",
  );
});
