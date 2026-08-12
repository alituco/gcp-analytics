import assert from "node:assert/strict";
import test from "node:test";

import {
  dunnDailyReportSchedulerTestUtils,
  isDunnDailyReportSchedulerEnabled,
} from "./dunnDailyReportScheduler.service";

const DUNN_FLAG = "DUNN_DAILY_REPORT_SCHEDULER_ENABLED";
const RUSTY_FLAG = "RUSTY_PLUM_SCHEDULER_ENABLED";

function withSchedulerFlags(
  values: { dunn?: string; rusty?: string },
  run: () => void,
) {
  const previousDunn = process.env[DUNN_FLAG];
  const previousRusty = process.env[RUSTY_FLAG];
  try {
    if (values.dunn == null) delete process.env[DUNN_FLAG];
    else process.env[DUNN_FLAG] = values.dunn;
    if (values.rusty == null) delete process.env[RUSTY_FLAG];
    else process.env[RUSTY_FLAG] = values.rusty;
    run();
  } finally {
    if (previousDunn == null) delete process.env[DUNN_FLAG];
    else process.env[DUNN_FLAG] = previousDunn;
    if (previousRusty == null) delete process.env[RUSTY_FLAG];
    else process.env[RUSTY_FLAG] = previousRusty;
  }
}

test("Dunn scheduler follows the Rusty scheduler flag by default", () => {
  withSchedulerFlags({ rusty: "true" }, () => {
    assert.equal(isDunnDailyReportSchedulerEnabled(), true);
  });
  withSchedulerFlags({ rusty: "false" }, () => {
    assert.equal(isDunnDailyReportSchedulerEnabled(), false);
  });
});

test("Dunn scheduler flag overrides the Rusty scheduler flag", () => {
  withSchedulerFlags({ dunn: "false", rusty: "true" }, () => {
    assert.equal(isDunnDailyReportSchedulerEnabled(), false);
  });
  withSchedulerFlags({ dunn: "true", rusty: "false" }, () => {
    assert.equal(isDunnDailyReportSchedulerEnabled(), true);
  });
});

test("a later scheduled minute can resend the same prior-day report", () => {
  const firstRunParts = {
    year: 2026,
    month: 8,
    day: 11,
    hour: 17,
    minute: 0,
    weekday: 2,
  };
  const laterRunParts = { ...firstRunParts, hour: 18, minute: 34 };

  assert.notEqual(
    dunnDailyReportSchedulerTestUtils.scheduledMinuteKey(103, firstRunParts),
    dunnDailyReportSchedulerTestUtils.scheduledMinuteKey(103, laterRunParts),
  );
});

test("saving a schedule during its due minute can trigger immediately", () => {
  const cron = dunnDailyReportSchedulerTestUtils.parseCron("34 18 * * *");
  assert.ok(cron);
  const now = new Date("2026-08-12T01:34:20.000Z");

  const immediate = dunnDailyReportSchedulerTestUtils.nextRunAt(
    now,
    cron,
    "America/Los_Angeles",
    true,
  );
  const nextDay = dunnDailyReportSchedulerTestUtils.nextRunAt(
    now,
    cron,
    "America/Los_Angeles",
    false,
  );

  assert.equal(immediate?.toISOString(), now.toISOString());
  assert.equal(nextDay?.toISOString(), "2026-08-13T01:34:00.000Z");
});
