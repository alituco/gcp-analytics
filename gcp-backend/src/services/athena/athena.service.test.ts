import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import {
  AthenaClient,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  StartQueryExecutionCommand,
  StopQueryExecutionCommand,
  type GetQueryExecutionCommandOutput,
  type GetQueryResultsCommandOutput,
  type StartQueryExecutionCommandOutput,
} from "@aws-sdk/client-athena";

type QueryCommand =
  | StartQueryExecutionCommand
  | GetQueryExecutionCommand
  | GetQueryResultsCommand
  | StopQueryExecutionCommand;

function mockQuery(
  t: TestContext,
  input: {
    pages: GetQueryResultsCommandOutput[];
    start?: StartQueryExecutionCommandOutput;
    execution?: GetQueryExecutionCommandOutput;
    poll?: (signal: AbortSignal) => Promise<GetQueryExecutionCommandOutput>;
  },
) {
  const commands: QueryCommand[] = [];
  let pageIndex = 0;
  t.mock.method(
    AthenaClient.prototype,
    "send",
    async (command: QueryCommand, options?: { abortSignal?: AbortSignal }) => {
      commands.push(command);
      if (command instanceof StartQueryExecutionCommand) {
        return input.start ?? { QueryExecutionId: "query-123" };
      }
      if (command instanceof GetQueryExecutionCommand) {
        if (input.poll) {
          assert.ok(options?.abortSignal);
          return input.poll(options.abortSignal);
        }
        return (
          input.execution ?? {
            QueryExecution: {
              Status: { State: "SUCCEEDED" },
              Statistics: { DataScannedInBytes: 456 },
            },
          }
        );
      }
      if (command instanceof StopQueryExecutionCommand) {
        return {};
      }
      assert.ok(command instanceof GetQueryResultsCommand);
      assert.ok(
        pageIndex < input.pages.length,
        "Unexpected result page request",
      );
      return input.pages[pageIndex++];
    },
  );

  // Isolate environment loading and the module-level result cache. No env files
  // or AWS credential providers are needed for these mocked SDK tests.
  const environmentId = require.resolve("../../config/loadEnvironment");
  const serviceId = require.resolve("./athena.service");
  const previousModules = [environmentId, serviceId].map(
    (id) => [id, require.cache[id]] as const,
  );
  t.after(() => {
    for (const [id, previous] of previousModules) {
      if (previous) require.cache[id] = previous;
      else delete require.cache[id];
    }
  });
  const environment = new Module(environmentId);
  environment.exports = { loadEnvironment: () => undefined };
  environment.loaded = true;
  require.cache[environmentId] = environment;
  delete require.cache[serviceId];
  const service = createRequire(__filename)(
    serviceId,
  ) as typeof import("./athena.service");
  return { ...service, commands };
}

function page(
  values: Array<Array<string | null>>,
  nextToken?: string,
): GetQueryResultsCommandOutput {
  return {
    $metadata: {},
    ResultSet: {
      ResultSetMetadata: {
        ColumnInfo: [
          { Name: "item", Type: "varchar" },
          { Name: "quantity", Type: "varchar" },
        ],
      },
      Rows: values.map((row) => ({
        Data: row.map((value) =>
          value === null ? {} : { VarCharValue: value },
        ),
      })),
    },
    NextToken: nextToken,
  };
}

test("streaming executes once, parses pages and awaits each consumer", async (t) => {
  const { streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [
      page(
        [
          ["item", "quantity"],
          ["Coffee", "2"],
          ["", null],
        ],
        "next-page",
      ),
      page([["Tea", "1"]]),
    ],
  });
  let releaseBatch!: () => void;
  const batchGate = new Promise<void>((resolve) => {
    releaseBatch = resolve;
  });
  let announceBatch!: () => void;
  const batchStarted = new Promise<void>((resolve) => {
    announceBatch = resolve;
  });
  const batches: Array<Array<Record<string, string | null>>> = [];
  const pending = streamAthenaQueryRows(
    "SELECT streamed_rows",
    async (rows) => {
      batches.push([...rows]);
      if (batches.length === 1) {
        announceBatch();
        await batchGate;
      }
      // Consumers may release their batch contents; totals must remain correct.
      rows.length = 0;
    },
  );
  await batchStarted;
  assert.equal(
    commands.filter((command) => command instanceof GetQueryResultsCommand)
      .length,
    1,
  );
  releaseBatch();
  assert.deepEqual(await pending, {
    queryExecutionId: "query-123",
    rowCount: 3,
    dataScannedBytes: 456,
  });
  assert.deepEqual(batches, [
    [
      { item: "Coffee", quantity: "2" },
      { item: "", quantity: null },
    ],
    [{ item: "Tea", quantity: "1" }],
  ]);
  assert.equal(
    commands.filter((command) => command instanceof StartQueryExecutionCommand)
      .length,
    1,
  );
  assert.deepEqual(
    commands
      .filter((command) => command instanceof GetQueryResultsCommand)
      .map((command) => command.input),
    [
      { QueryExecutionId: "query-123", NextToken: undefined },
      { QueryExecutionId: "query-123", NextToken: "next-page" },
    ],
  );
});

test("array API retains caching while streaming always executes and bypasses cache", async (t) => {
  const { runAthenaQuery, streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [
      page([
        ["item", "quantity"],
        ["Original", "1"],
      ]),
      page([
        ["item", "quantity"],
        ["Fresh", "2"],
      ]),
    ],
  });
  const options = { cacheTtlSeconds: 60 };
  const original = await runAthenaQuery("SELECT cached_rows", options);
  assert.strictEqual(
    await runAthenaQuery("SELECT cached_rows", options),
    original,
  );
  const streamed: Array<Record<string, string | null>> = [];
  await streamAthenaQueryRows("SELECT cached_rows", async (rows) => {
    streamed.push(...rows);
  });
  assert.deepEqual(streamed, [{ item: "Fresh", quantity: "2" }]);
  assert.deepEqual(original, [{ item: "Original", quantity: "1" }]);
  assert.strictEqual(
    await runAthenaQuery("SELECT cached_rows", options),
    original,
  );
  assert.equal(
    commands.filter((command) => command instanceof StartQueryExecutionCommand)
      .length,
    2,
  );
});

test("callback failure propagates unchanged and prevents later page requests", async (t) => {
  const { streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [
      page(
        [
          ["item", "quantity"],
          ["Coffee", "1"],
        ],
        "must-not-fetch",
      ),
    ],
  });
  const failure = new Error("local disk full");
  await assert.rejects(
    streamAthenaQueryRows("SELECT rows", async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(
    commands.filter((command) => command instanceof GetQueryResultsCommand)
      .length,
    1,
  );
});

test("header-only results emit no batches and missing scan statistics are null", async (t) => {
  const { streamAthenaQueryRows } = mockQuery(t, {
    pages: [page([["item", "quantity"]])],
    execution: {
      $metadata: {},
      QueryExecution: { Status: { State: "SUCCEEDED" } },
    },
  });
  const result = await streamAthenaQueryRows("SELECT empty_rows", async () => {
    assert.fail("Empty results must not emit a batch");
  });
  assert.deepEqual(result, {
    queryExecutionId: "query-123",
    rowCount: 0,
    dataScannedBytes: null,
  });
});

test("managed query results omit the explicit S3 result configuration", async (t) => {
  const previous = process.env.ATHENA_USE_MANAGED_RESULTS;
  process.env.ATHENA_USE_MANAGED_RESULTS = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.ATHENA_USE_MANAGED_RESULTS;
    else process.env.ATHENA_USE_MANAGED_RESULTS = previous;
  });
  const { streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [page([["item", "quantity"]])],
  });
  await streamAthenaQueryRows("SELECT managed_rows", async () => undefined);
  const start = commands.find(
    (command) => command instanceof StartQueryExecutionCommand,
  );
  assert.ok(start);
  assert.equal(start.input.ResultConfiguration, undefined);
});

for (const state of ["FAILED", "CANCELLED"] as const) {
  test(`${state} execution fails without fetching result pages`, async (t) => {
    const { streamAthenaQueryRows, commands } = mockQuery(t, {
      pages: [],
      execution: {
        $metadata: {},
        QueryExecution: {
          Status: { State: state, StateChangeReason: "mock reason" },
        },
      },
    });
    await assert.rejects(
      streamAthenaQueryRows("SELECT failed_rows", async () => undefined),
      new RegExp(`Athena query ${state}: mock reason`),
    );
    assert.equal(
      commands.some((command) => command instanceof GetQueryResultsCommand),
      false,
    );
  });
}

test("missing execution ID fails before polling or pagination", async (t) => {
  const { streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [],
    start: { $metadata: {} },
  });
  await assert.rejects(
    streamAthenaQueryRows("SELECT rows", async () => undefined),
    /Athena did not return a QueryExecutionId/,
  );
  assert.equal(commands.length, 1);
});

test("array API preserves all pages and disabled caching", async (t) => {
  const { runAthenaQuery, commands } = mockQuery(t, {
    pages: [
      page(
        [
          ["item", "quantity"],
          ["Coffee", "1"],
        ],
        "second-page",
      ),
      page([["Tea", "2"]]),
      page([
        ["item", "quantity"],
        ["Fresh", "3"],
      ]),
    ],
  });
  const options = { cacheTtlSeconds: 0 };
  assert.deepEqual(await runAthenaQuery("SELECT uncached_rows", options), [
    { item: "Coffee", quantity: "1" },
    { item: "Tea", quantity: "2" },
  ]);
  assert.deepEqual(await runAthenaQuery("SELECT uncached_rows", options), [
    { item: "Fresh", quantity: "3" },
  ]);
  assert.equal(
    commands.filter((command) => command instanceof StartQueryExecutionCommand)
      .length,
    2,
  );
});

test("streaming retains the configured execution timeout", async (t) => {
  const { streamAthenaQueryRows, commands } = mockQuery(t, {
    pages: [],
    execution: {
      $metadata: {},
      QueryExecution: { Status: { State: "RUNNING" } },
    },
  });
  await assert.rejects(
    streamAthenaQueryRows("SELECT slow_rows", async () => undefined, {
      timeoutMs: 1,
    }),
    /Athena query timed out after 0\.001s/,
  );
  assert.equal(
    commands.some((command) => command instanceof GetQueryResultsCommand),
    false,
  );
  const stop = commands.find(
    (command) => command instanceof StopQueryExecutionCommand,
  );
  assert.ok(stop);
  assert.deepEqual(stop.input, { QueryExecutionId: "query-123" });
});

test("execution deadline interrupts an in-flight status request, reports its query ID and requests cancellation", async (t) => {
  const { streamAthenaQueryRows, AthenaQueryTimeoutError, commands } =
    mockQuery(t, {
      pages: [],
      poll: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    });
  // AbortSignal.timeout alone does not keep a mocked SDK socket alive.
  const keepAlive = setTimeout(() => {}, 3000);
  t.after(() => clearTimeout(keepAlive));
  await assert.rejects(
    streamAthenaQueryRows("SELECT stalled", async () => {}, { timeoutMs: 400 }),
    (err: unknown) =>
      err instanceof AthenaQueryTimeoutError &&
      err.queryExecutionId === "query-123" &&
      err.timeoutMs === 400,
  );
  assert.deepEqual(
    commands.map((cmd) => cmd.constructor.name),
    [
      "StartQueryExecutionCommand",
      "GetQueryExecutionCommand",
      "StopQueryExecutionCommand",
    ],
  );
});

test("closing an export cancels a running query before results are fetched", async (t) => {
  const { streamAthenaQueryRows, commands } = mockQuery(t, { pages: [] });
  const client = new AbortController();
  const reason = new Error("client disconnected");
  await assert.rejects(
    streamAthenaQueryRows("SELECT cancelled", async () => {}, {
      signal: client.signal,
      onExecutionStage(stage) {
        if (stage === "submitted") client.abort(reason);
      },
    }),
    reason,
  );
  assert.deepEqual(
    commands.map((cmd) => cmd.constructor.name),
    ["StartQueryExecutionCommand", "StopQueryExecutionCommand"],
  );
});
