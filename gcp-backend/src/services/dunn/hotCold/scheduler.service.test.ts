import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import type { QueryConfig } from "pg";

const testRequire = createRequire(__filename);
function stub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

type RefreshInput = Parameters<
  typeof import("./analysis.service").refreshDunnHotColdWeeks
>[0];

const pool: {
  query: (query: string | QueryConfig, values?: unknown[]) => Promise<never>;
  connect: () => Promise<unknown>;
} = {
  query: async () => {
    throw new Error("Unexpected database query outside the scheduler harness");
  },
  connect: async (): Promise<unknown> => {
    throw new Error(
      "Unexpected database connection outside the scheduler harness",
    );
  },
};
const dependencies: {
  enabled: boolean;
  refresh: (input: RefreshInput) => Promise<void>;
  alert: (input: unknown) => Promise<void>;
} = {
  enabled: true,
  refresh: async () => {
    throw new Error("Unexpected refresh outside the scheduler harness");
  },
  alert: async () => {
    throw new Error("Unexpected alert outside the scheduler harness");
  },
};
class StubBatchRefreshError extends Error {
  constructor(readonly failures: Array<{ weekStart: string; error: Error }>) {
    super("Some weeks failed to refresh");
  }
}

// Preserve the real repository's due-query and advisory-lock behavior while
// preventing every database, Athena, filesystem snapshot and email operation.
stub("../../../config/db", { pool });
stub("../../../config/env", {
  getOptionalBooleanEnv: () => dependencies.enabled,
});
stub("../../rusty/rustyOpsAlert.service", {
  sendPlumFailureAlert: (input: unknown) => dependencies.alert(input),
});
const { DunnHotColdError, validateDunnHotColdPublicationReadiness } =
  testRequire("./analysis.service") as typeof import("./analysis.service");
stub("./analysis.service", {
  DunnHotColdError,
  DunnHotColdBatchRefreshError: StubBatchRefreshError,
  refreshDunnHotColdWeeks: (input: RefreshInput) => dependencies.refresh(input),
});
const {
  dunnHotColdSchedulePlan,
  listDunnHotColdScheduledWeeksDue,
  runDunnHotColdScheduledRefresh,
  startDunnHotColdScheduler,
  stopDunnHotColdSchedulerForTests,
} = testRequire("./scheduler.service") as typeof import("./scheduler.service");

const MINUTE = 60_000;
const SIX_HOURS = 6 * 60 * MINUTE;
const RETRY_DELAY = 15 * MINUTE;

function harness(t: TestContext, start = "2026-09-23T11:00:00Z") {
  stopDunnHotColdSchedulerForTests();
  const state = {
    now: Date.parse(start),
    missingWeeks: new Set<string>(),
    queries: [] as string[],
    connections: 0,
    releases: 0,
    locked: true,
    connectionError: false,
    lockError: false,
    lookupError: false,
    refreshes: [] as RefreshInput[],
    alerts: [] as unknown[],
    onRefresh: async (input: RefreshInput) => {
      for (const week of input.weekStarts) state.missingWeeks.delete(week);
    },
  };
  t.mock.method(pool, "connect", async () => {
    state.connections++;
    if (state.connectionError) throw new Error("database unavailable");
    return {
      query: async (query: string) => {
        state.queries.push(query);
        if (query.includes("pg_try_advisory_lock")) {
          if (state.lockError) throw new Error("lock query failed");
          return { rows: [{ locked: state.locked }] };
        }
        assert.ok(query.includes("pg_advisory_unlock"), query);
        return { rows: [] };
      },
      release: () => state.releases++,
    };
  });
  t.mock.method(pool, "query", async (query: string, values?: unknown[]) => {
    state.queries.push(query);
    assert.ok(query.includes("FROM unnest($1::date[])"), query);
    if (state.lookupError) throw new Error("due lookup failed");
    const weeks = values?.[0] as string[];
    const rows = weeks
      .filter((week) => state.missingWeeks.has(week))
      .map((week_start) => ({ week_start }));
    return { rows, rowCount: rows.length } as never;
  });
  t.mock.method(dependencies, "refresh", async (input: RefreshInput) => {
    state.refreshes.push(input);
    await state.onRefresh(input);
  });
  t.mock.method(dependencies, "alert", async (input: unknown) => {
    state.alerts.push(input);
  });
  dependencies.enabled = true;
  t.after(() => {
    stopDunnHotColdSchedulerForTests();
    dependencies.enabled = true;
  });
  return {
    state,
    check: () => runDunnHotColdScheduledRefresh(() => new Date(state.now)),
  };
}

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

test("completed daily work makes no database calls between six-hour checks", async (t) => {
  const h = harness(t);
  await h.check();
  const queriesAfterStartup = h.state.queries.length;
  assert.ok(queriesAfterStartup > 0);
  assert.equal(h.state.connections, 1);
  assert.equal(h.state.releases, 1);
  const startedAt = h.state.now;

  // Exercise every existing local timer tick, including the old five-minute
  // lookup and fifteen-minute refresh intervals, without a database wakeup.
  for (let elapsed = 30_000; elapsed < SIX_HOURS; elapsed += 30_000) {
    h.state.now = startedAt + elapsed;
    await h.check();
  }
  assert.equal(h.state.queries.length, queriesAfterStartup);
  assert.equal(h.state.connections, 1);
  assert.equal(h.state.refreshes.length, 0);
  h.state.now = startedAt + SIX_HOURS;
  await h.check();
  assert.equal(h.state.connections, 2);
});

test("a successful refresh starts its six-hour idle period after work finishes", async (t) => {
  const h = harness(t);
  h.state.missingWeeks.add("2026-09-21");
  h.state.onRefresh = async () => {
    h.state.now += 20 * MINUTE;
    h.state.missingWeeks.clear();
  };
  const startedAt = h.state.now;
  await h.check();
  assert.equal(h.state.refreshes.length, 1);
  assert.equal(h.state.releases, 1);
  const finishedAt = h.state.now;
  const queriesAfterCompletion = h.state.queries.length;

  h.state.now = startedAt + SIX_HOURS;
  await h.check();
  h.state.now = finishedAt + SIX_HOURS - 1;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterCompletion);
  h.state.now = finishedAt + SIX_HOURS;
  await h.check();
  assert.equal(h.state.connections, 2);
  assert.equal(h.state.refreshes.length, 1);
});

test("a refresh finishing after 06:00 does not postpone the new daily plan", async (t) => {
  const h = harness(t, "2026-09-23T10:50:00Z");
  h.state.missingWeeks.add("2026-09-21");
  h.state.onRefresh = async () => {
    if (h.state.refreshes.length === 1) h.state.now += 20 * MINUTE;
    h.state.missingWeeks.clear();
  };
  await h.check();
  assert.equal(h.state.refreshes[0].dataThrough, "2026-09-21");
  assert.equal(new Date(h.state.now).toISOString(), "2026-09-23T11:10:00.000Z");

  // The old plan completed, but today's newer data-through target is still due.
  h.state.missingWeeks.add("2026-09-21");
  h.state.now += 30_000;
  await h.check();
  assert.equal(h.state.connections, 2);
  assert.equal(h.state.refreshes.length, 2);
  assert.equal(h.state.refreshes[1].dataThrough, "2026-09-22");
});

test("a long failed refresh waits fifteen minutes after failure before retrying", async (t) => {
  const h = harness(t);
  h.state.missingWeeks.add("2026-09-21");
  h.state.onRefresh = async () => {
    h.state.now += 20 * MINUTE;
    throw new Error("source extraction timed out");
  };
  await assert.doesNotReject(h.check());
  assert.equal(h.state.refreshes.length, 1);
  assert.equal(h.state.alerts.length, 1);
  const failedAt = h.state.now;
  const queriesAfterFailure = h.state.queries.length;
  h.state.onRefresh = async () => {
    h.state.missingWeeks.clear();
  };
  await h.check();
  h.state.now = failedAt + RETRY_DELAY - 1;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterFailure);
  assert.equal(h.state.connections, 1);
  h.state.now++;
  await h.check();
  assert.equal(h.state.connections, 2);
  assert.equal(h.state.refreshes.length, 2);
});

for (const boundary of [
  {
    name: "spring daylight-saving change",
    start: "2026-03-08T07:30:00Z",
    due: "2026-03-08T11:00:00Z",
  },
  {
    name: "fall daylight-saving change",
    start: "2026-11-01T06:30:00Z",
    due: "2026-11-01T12:00:00Z",
  },
]) {
  test(`the 06:00 Central boundary overrides an idle deadline across the ${boundary.name}`, async (t) => {
    const h = harness(t, boundary.start);
    await h.check();
    const queriesBeforeBoundary = h.state.queries.length;
    h.state.now = Date.parse(boundary.due) - 1;
    await h.check();
    assert.equal(h.state.queries.length, queriesBeforeBoundary);
    h.state.now++;
    await h.check();
    assert.equal(h.state.connections, 2);
    assert.ok(h.state.now - Date.parse(boundary.start) < SIX_HOURS);
  });
}

test("startup catches up missing current-week and Tuesday correction work immediately", async (t) => {
  const h = harness(t, "2026-09-23T18:00:00Z");
  h.state.missingWeeks = new Set(["2026-09-21", "2026-08-10"]);
  await h.check();
  assert.equal(h.state.refreshes.length, 1);
  assert.deepEqual(h.state.refreshes[0].weekStarts, [
    "2026-09-21",
    "2026-08-10",
  ]);
  assert.equal(h.state.refreshes[0].triggerType, "scheduled");
  assert.equal(h.state.refreshes[0].dataThrough, "2026-09-22");
  const queriesAfterRefresh = h.state.queries.length;
  h.state.now += RETRY_DELAY;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterRefresh);
});

test("lock contention waits fifteen minutes without polling or alerting", async (t) => {
  const h = harness(t);
  h.state.locked = false;
  await h.check();
  assert.equal(h.state.releases, 1);
  assert.equal(h.state.refreshes.length, 0);
  assert.equal(h.state.alerts.length, 0);
  h.state.locked = true;
  const attemptedAt = h.state.now;
  const queriesAfterContention = h.state.queries.length;
  h.state.now = attemptedAt + RETRY_DELAY - 1;
  await h.check();
  assert.equal(h.state.connections, 1);
  assert.equal(h.state.queries.length, queriesAfterContention);
  h.state.now++;
  await h.check();
  assert.equal(h.state.connections, 2);
  assert.ok(h.state.queries.length > queriesAfterContention);
});

for (const failure of [
  "connectionError",
  "lockError",
  "lookupError",
] as const) {
  test(`${failure} is contained and retried after fifteen minutes`, async (t) => {
    const h = harness(t);
    h.state[failure] = true;
    await assert.doesNotReject(h.check());
    assert.equal(h.state.refreshes.length, 0);
    assert.ok(h.state.alerts.length > 0);
    h.state[failure] = false;
    const attemptedAt = h.state.now;
    const queriesAfterFailure = h.state.queries.length;
    h.state.now = attemptedAt + RETRY_DELAY - 1;
    await h.check();
    assert.equal(h.state.connections, 1);
    assert.equal(h.state.queries.length, queriesAfterFailure);
    h.state.now++;
    await h.check();
    assert.equal(h.state.connections, 2);
    const queriesAfterRecovery = h.state.queries.length;
    h.state.now += RETRY_DELAY;
    await h.check();
    assert.equal(h.state.queries.length, queriesAfterRecovery);
  });
}

test("failed refresh retries after fifteen minutes and then returns to six-hour idling", async (t) => {
  const h = harness(t);
  h.state.missingWeeks.add("2026-09-21");
  h.state.onRefresh = async () => {
    throw new StubBatchRefreshError([
      { weekStart: "2026-09-21", error: new Error("source data is not ready") },
    ]);
  };
  await assert.doesNotReject(h.check());
  assert.equal(h.state.refreshes.length, 1);
  assert.equal(h.state.alerts.length, 1);
  h.state.onRefresh = async () => {
    h.state.missingWeeks.clear();
  };
  const attemptedAt = h.state.now;
  const queriesAfterFailure = h.state.queries.length;
  h.state.now = attemptedAt + RETRY_DELAY - 1;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterFailure);
  h.state.now++;
  await h.check();
  assert.equal(h.state.refreshes.length, 2);
  const queriesAfterRecovery = h.state.queries.length;
  h.state.now += RETRY_DELAY;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterRecovery);
});

test("Thanksgiving alone waits six hours without polling, while additional gaps alert and retry in fifteen minutes", async (t) => {
  const h = harness(t, "2026-12-04T17:22:00Z");
  const weekStart = "2026-11-23";
  h.state.missingWeeks.add(weekStart);
  const incompleteDates = ["2026-11-26"];
  h.state.onRefresh = async () => {
    try {
      validateDunnHotColdPublicationReadiness({
        triggerType: "scheduled",
        sourceReadiness: {
          sourceDayCount: 7,
          sourceRowCount: 1000,
          sourceConflictingPhysicalKeyCount: 0,
          sourceMaxIngestedAt: "2026-12-04T17:00:00Z",
        },
        dailyReadiness: {
          startDate: weekStart,
          endDate: "2026-11-29",
          isComplete: false,
          incompleteDates,
          evaluatedAt: new Date(h.state.now).toISOString(),
        },
      });
    } catch (error) {
      assert.ok(error instanceof DunnHotColdError);
      throw new StubBatchRefreshError([{ weekStart, error }]);
    }
  };

  await h.check();
  const queriesAfterGap = h.state.queries.length;
  h.state.now += SIX_HOURS - 1;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterGap);
  h.state.now++;
  await h.check();
  assert.equal(h.state.refreshes.length, 2);
  assert.deepEqual(h.state.alerts, []);

  incompleteDates.push("2026-11-27");
  h.state.now += SIX_HOURS;
  await h.check();
  assert.equal(h.state.alerts.length, 1);
  h.state.now += RETRY_DELAY;
  await h.check();
  assert.equal(h.state.alerts.length, 2);
  assert.equal(h.state.refreshes.length, 4);
});

const thanksgivingGap = {
  weekStart: "2026-11-23",
  error: new DunnHotColdError("source_incomplete", "Thanksgiving", [
    "2026-11-26",
  ]),
};

for (const currentFailure of ["partial publication", "source error"]) {
  test(`a mixed batch retries only a current ${currentFailure} after fifteen minutes`, async (t) => {
    const h = harness(t, "2026-12-16T13:00:00Z");
    const current = "2026-12-14";
    h.state.missingWeeks = new Set([current, thanksgivingGap.weekStart]);
    const startedAt = h.state.now;
    h.state.onRefresh = async () => {
      if (h.state.refreshes.length === 1) {
        // A WTD publication can stop short without appearing in failures.
        const failures: Array<{ weekStart: string; error: Error }> = [
          thanksgivingGap,
        ];
        if (currentFailure === "source error") {
          failures.push({
            weekStart: current,
            error: new Error("source not ready"),
          });
        }
        throw new StubBatchRefreshError(failures);
      }
      h.state.missingWeeks.delete(current);
    };

    await h.check();
    assert.deepEqual(h.state.refreshes[0].weekStarts, [
      current,
      thanksgivingGap.weekStart,
    ]);
    assert.equal(
      h.state.alerts.length,
      currentFailure === "source error" ? 1 : 0,
    );
    h.state.now += RETRY_DELAY;
    await h.check();
    assert.deepEqual(h.state.refreshes[1].weekStarts, [current]);
    const queriesAfterRecovery = h.state.queries.length;
    h.state.now = startedAt + SIX_HOURS - 1;
    await h.check();
    assert.equal(h.state.queries.length, queriesAfterRecovery);
    h.state.now++;
    await h.check();
    assert.deepEqual(h.state.refreshes[2].weekStarts, [
      thanksgivingGap.weekStart,
    ]);
  });
}

test("Tuesday's 06:00 sweep still runs while the known gap retries only four times a day", async (t) => {
  const h = harness(t, "2026-12-15T11:45:00Z");
  h.state.missingWeeks.add(thanksgivingGap.weekStart);
  h.state.onRefresh = async ({ weekStarts }) => {
    if (weekStarts.includes(thanksgivingGap.weekStart)) {
      throw new StubBatchRefreshError([thanksgivingGap]);
    }
    h.state.missingWeeks = new Set([thanksgivingGap.weekStart]);
  };
  await h.check();
  const tuesday = dunnHotColdSchedulePlan(new Date(h.state.now + RETRY_DELAY));
  h.state.missingWeeks = new Set([
    ...tuesday.weekStarts,
    ...tuesday.correctionWeekStarts,
  ]);
  for (
    let elapsed = RETRY_DELAY;
    elapsed < 24 * 60 * MINUTE;
    elapsed += RETRY_DELAY
  ) {
    h.state.now += RETRY_DELAY;
    await h.check();
  }
  assert.deepEqual(
    h.state.refreshes.map(({ weekStarts }) => weekStarts),
    [
      [thanksgivingGap.weekStart],
      [
        "2026-12-14",
        "2026-12-07",
        "2026-11-30",
        "2026-11-16",
        "2026-11-09",
        "2026-11-02",
      ],
      [thanksgivingGap.weekStart],
      [thanksgivingGap.weekStart],
      [thanksgivingGap.weekStart],
    ],
  );
  assert.equal(h.state.connections, 5);
  assert.deepEqual(h.state.alerts, []);
});

test("successful but incomplete publication retries only the unfinished week", async (t) => {
  const h = harness(t);
  h.state.missingWeeks = new Set(["2026-09-21", "2026-08-10"]);
  h.state.onRefresh = async () => {
    h.state.missingWeeks.delete("2026-08-10");
    // The WTD refresh succeeded, but publication still does not cover the
    // requested data-through date. A return without an error is not completion.
  };
  await h.check();
  assert.equal(h.state.refreshes.length, 1);
  assert.equal(h.state.alerts.length, 0);
  const queriesAfterPartial = h.state.queries.length;
  h.state.now += RETRY_DELAY - 1;
  await h.check();
  assert.equal(h.state.queries.length, queriesAfterPartial);
  h.state.now++;
  await h.check();
  assert.equal(h.state.refreshes.length, 2);
  assert.deepEqual(h.state.refreshes[1].weekStarts, ["2026-09-21"]);
});

test("a failed completion lookup retries without rebuilding already completed work", async (t) => {
  const h = harness(t);
  h.state.missingWeeks.add("2026-09-21");
  h.state.onRefresh = async () => {
    h.state.missingWeeks.clear();
    h.state.lookupError = true;
  };
  await assert.doesNotReject(h.check());
  assert.equal(h.state.refreshes.length, 1);
  assert.ok(h.state.alerts.length > 0);
  h.state.lookupError = false;
  h.state.now += RETRY_DELAY;
  await h.check();
  assert.equal(h.state.connections, 2);
  assert.equal(h.state.refreshes.length, 1);
});

test("alert delivery failure cannot reject the background tick or cause rapid retries", async (t) => {
  const h = harness(t);
  h.state.lookupError = true;
  t.mock.method(dependencies, "alert", async () => {
    throw new Error("alert transport unavailable");
  });
  t.mock.method(console, "error", () => undefined);
  await assert.doesNotReject(h.check());
  h.state.lookupError = false;
  h.state.now += RETRY_DELAY - 1;
  await h.check();
  assert.equal(h.state.connections, 1);
  h.state.now++;
  await h.check();
  assert.equal(h.state.connections, 2);
});

test("a concurrent local tick does not overlap an active refresh", async (t) => {
  const h = harness(t);
  h.state.missingWeeks.add("2026-09-21");
  let finishRefresh!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const finish = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  h.state.onRefresh = async () => {
    markStarted();
    await finish;
    h.state.missingWeeks.clear();
  };
  const runningCheck = h.check();
  await started;
  const queriesDuringRefresh = h.state.queries.length;
  h.state.now += RETRY_DELAY;
  await h.check();
  assert.equal(h.state.connections, 1);
  assert.equal(h.state.queries.length, queriesDuringRefresh);
  finishRefresh();
  await runningCheck;
  assert.equal(h.state.releases, 1);
});

test("stopping resets the idle deadline so a restart reconciles immediately", async (t) => {
  const h = harness(t);
  await h.check();
  h.state.now += MINUTE;
  await h.check();
  assert.equal(h.state.connections, 1);
  stopDunnHotColdSchedulerForTests();
  await h.check();
  assert.equal(h.state.connections, 2);
});

test("the enabled scheduler checks on startup and stops its local timer cleanly", async (t) => {
  const h = harness(t);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: h.state.now });
  t.mock.method(console, "log", () => undefined);
  dependencies.enabled = false;
  startDunnHotColdScheduler();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.state.connections, 0);
  dependencies.enabled = true;
  startDunnHotColdScheduler();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.state.connections, 1);
  t.mock.timers.tick(5 * MINUTE);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.state.connections, 1);
  stopDunnHotColdSchedulerForTests();
  t.mock.timers.tick(SIX_HOURS);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.state.connections, 1);
});
