import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { Module } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

const FILES = [
  "payment.json",
  "payment.xlsx",
  "workbook.json",
  "orders.ndjson",
  "reconciliation.json",
  "manifest.json",
] as const;
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

async function harness(t: TestContext, accountKey = "rusty_taco") {
  const directory = await mkdtemp(path.join(tmpdir(), "ezcater-archive-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousEnvironment = process.env.APP_ENV;
  process.env.APP_ENV = "staging";
  t.after(() => {
    if (previousEnvironment === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousEnvironment;
  });
  const buffers = new Map(
    FILES.map((filename) => [filename, Buffer.from(filename)]),
  );
  const row = {
    payment_id: "101",
    snapshot_path: directory,
    manifest_sha256: digest(buffers.get("manifest.json")!),
    source_files_sha256: Object.fromEntries(
      FILES.filter((name) => name !== "payment.xlsx").map((name) => [
        name,
        digest(buffers.get(name)!),
      ]),
    ),
  };
  const archives: unknown[][] = [];
  const imports: unknown[][] = [];
  const output: unknown[][] = [];
  t.mock.method(console, "log", (...args: unknown[]) => output.push(args));
  const replacements: [string, Record<string, unknown>][] = [
    ["../config/loadEnvironment", { loadEnvironment: () => undefined }],
    [
      "../config/db",
      {
        pool: {
          query: async (sql: string, params: unknown[]) => {
            assert.match(sql, /manifest_sha256,source_files_sha256/);
            assert.deepEqual(params, ["101", accountKey]);
            assert.match(sql, /account_key=\$2/);
            return { rows: [row] };
          },
        },
      },
    ],
    [
      "../services/ezcaterPortal/config/accounts",
      {
        accountStorage: () => directory,
        legacyStorageRoot: () => directory,
        getPortalAccount: (key: string) => {
          assert.ok(["rusty_taco", "dunn_brothers"].includes(key));
          return { key };
        },
      },
    ],
    [
      "../services/ezcaterPortal/financials/sourceArchive.service",
      {
        SOURCE_FILES: FILES,
        prepareSourceSnapshot: async (...args: unknown[]) => {
          assert.deepEqual(args, [directory, "101", accountKey]);
          return {
            snapshotId: "20260915T190000Z-abcdef12",
            buffers,
            manifestSha256: digest(buffers.get("manifest.json")!),
            storeKey: "7",
          };
        },
        archiveSourceSnapshot: async (...args: unknown[]) => {
          archives.push(args);
          return { id: SOURCE_ID, uploadStatus: "uploaded" };
        },
      },
    ],
    [
      "../services/ezcaterPortal/financials/paymentStorage.service",
      {
        importFinancialSnapshot: async (...args: unknown[]) =>
          imports.push(args),
      },
    ],
  ];
  const moduleNames = [
    ...replacements.map(([name]) => name),
    "./archive_ezcater_sources",
  ];
  const oldCache = new Map(
    moduleNames.map((name) => {
      const id = require.resolve(name);
      return [id, require.cache[id]];
    }),
  );
  t.after(() => {
    for (const [id, value] of oldCache) {
      if (value) require.cache[id] = value;
      else delete require.cache[id];
    }
  });
  delete require.cache[require.resolve("./archive_ezcater_sources")];
  for (const [name, value] of replacements) {
    const id = require.resolve(name);
    const replacement = new Module(id);
    replacement.filename = id;
    replacement.loaded = true;
    replacement.exports = value;
    require.cache[id] = replacement;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cli: typeof import("./archive_ezcater_sources") = require("./archive_ezcater_sources");
  return { cli, directory, buffers, row, archives, imports, output };
}

test(
  "archive preview verifies imported hashes without uploading or attaching",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    await h.cli.runSourceArchiveBackfill([
      "--account",
      "rusty_taco",
      "--payment-id",
      "101",
    ]);
    assert.equal(h.output.length, 1);
    assert.deepEqual(h.archives, []);
    assert.deepEqual(h.imports, []);
  },
);

test("archive CLI requires an explicit source account before querying or uploading", async (t) => {
  const h = await harness(t);
  await assert.rejects(
    h.cli.runSourceArchiveBackfill(["--payment-id", "101", "--upload"]),
    /Specify --account/,
  );
  assert.deepEqual(h.archives, []);
  assert.deepEqual(h.imports, []);
});

test("Dunn archive CLI scopes the database, source validation, upload and financial attachment to Dunn", async (t) => {
  const h = await harness(t, "dunn_brothers");
  await h.cli.runSourceArchiveBackfill([
    "--account",
    "dunn_brothers",
    "--payment-id",
    "101",
    "--upload",
  ]);
  assert.deepEqual(h.archives, [
    [h.directory, { accountKey: "dunn_brothers", paymentId: "101" }],
  ]);
  assert.deepEqual(h.imports, [
    [
      h.directory,
      {
        accountKey: "dunn_brothers",
        sourceSnapshotId: SOURCE_ID,
        attachArchiveOnly: true,
      },
    ],
  ]);
});

test(
  "archive upload attaches only current identical evidence",
  { concurrency: false },
  async (t) => {
    const h = await harness(t);
    await h.cli.runSourceArchiveBackfill([
      "--account",
      "rusty_taco",
      "--payment-id",
      "101",
      "--upload",
    ]);
    assert.deepEqual(h.archives, [
      [h.directory, { accountKey: "rusty_taco", paymentId: "101" }],
    ]);
    assert.deepEqual(h.imports, [
      [
        h.directory,
        {
          accountKey: "rusty_taco",
          sourceSnapshotId: SOURCE_ID,
          attachArchiveOnly: true,
        },
      ],
    ]);
  },
);

for (const name of FILES.filter((filename) => filename !== "payment.xlsx"))
  test(
    `backfill rejects changed ${name} before writing S3 or database`,
    { concurrency: false },
    async (t) => {
      const h = await harness(t);
      h.buffers.set(name, Buffer.from("changed source"));
      await assert.rejects(
        h.cli.runSourceArchiveBackfill([
          "--account",
          "rusty_taco",
          "--payment-id",
          "101",
          "--upload",
        ]),
        /source files differ/,
      );
      assert.deepEqual(h.archives, []);
      assert.deepEqual(h.imports, []);
      assert.deepEqual(h.output, []);
    },
  );
