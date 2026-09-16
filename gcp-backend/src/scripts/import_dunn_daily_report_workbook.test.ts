import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import ExcelJS from "exceljs";

import { pool } from "../config/db";
import {
  assertDunnWorkbookImportEnvironment,
  buildDunnWorkbookImportManifest,
  importDunnWorkbook,
  inspectDunnWorkbook,
  parseDunnWorkbookImportArgs,
} from "./import_dunn_daily_report_workbook";

type WorkbookFixtureOptions = {
  netSalesHeader?: string;
  reportAsOf?: Date;
  comparisonStart?: Date;
  comparisonThrough?: Date;
  firstCompIndicator?: string;
  firstComparisonDate?: Date | string;
  blankFirstNetSales?: boolean;
  blankFirstCheckCount?: boolean;
};

async function createWorkbookFixture(
  options: WorkbookFixtureOptions = {},
): Promise<{ directory: string; filePath: string }> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "dunn-daily-workbook-import-test-"),
  );
  const filePath = path.join(directory, "Dunn Daily Report.xlsx");
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Summary - Sales vF");
  summary.getCell("D1").value =
    options.reportAsOf ?? new Date("2026-09-15T00:00:00.000Z");
  summary.getCell("D2").value =
    options.comparisonThrough ?? new Date("2025-09-16T00:00:00.000Z");
  summary.getCell("D5").value =
    options.comparisonStart ?? new Date("2025-01-06T00:00:00.000Z");

  const source = workbook.addWorksheet("Daily Sales Source Data");
  source.getCell("A1").value = "Location";
  source.getCell("B1").value = options.netSalesHeader ?? "Net Sales";
  source.getCell("C1").value = "Check Count";
  source.getCell("D1").value = "Date";
  source.getCell("L1").value = "Comp Indicator";

  // Rows outside the comparison window are intentionally valid but omitted
  // from the returned manifest.
  source.getCell("A2").value = "006 Freight House";
  source.getCell("B2").value = 999;
  source.getCell("C2").value = 99;
  source.getCell("D2").value = new Date("2025-01-05T00:00:00.000Z");

  source.getCell("A3").value = "006 Freight House";
  source.getCell("B3").value = options.blankFirstNetSales
    ? null
    : {
        formula: "1200+34.565",
        result: 1234.565,
      };
  source.getCell("C3").value = options.blankFirstCheckCount ? null : "1,234";
  source.getCell("D3").value =
    options.firstComparisonDate ?? new Date("2025-01-06T00:00:00.000Z");
  source.getCell("L3").value = options.firstCompIndicator ?? "Comp";

  // The importer deliberately preserves duplicate source keys at raw-row
  // grain; the effective database view performs the aggregation later.
  source.getCell("A4").value = "006 Freight House";
  source.getCell("B4").value = "$5.20";
  source.getCell("C4").value = 2;
  source.getCell("D4").value = new Date("2025-01-06T00:00:00.000Z");
  source.getCell("L4").value = "Comp";

  source.getCell("A5").value = "H\u00e9\u00e0dquarters Lab";
  source.getCell("B5").value = 2.1;
  source.getCell("C5").value = 1;
  source.getCell("D5").value = new Date("2025-04-24T00:00:00.000Z");
  source.getCell("L5").value = {
    formula:
      "IFERROR(INDEX('Summary - Sales vF'!$B$31:$B$97,MATCH(DSRData[[#This Row],[Location]],'Summary - Sales vF'!$D$31:$D$97,0)),\"\")",
  };

  source.getCell("A6").value = "219 St Michael";
  source.getCell("B6").value = 3308.62;
  source.getCell("C6").value = 234;
  source.getCell("D6").value = new Date("2025-09-16T00:00:00.000Z");
  source.getCell("L6").value = "Comp";

  source.getCell("A7").value = "219 St Michael";
  source.getCell("B7").value = 100;
  source.getCell("C7").value = 10;
  source.getCell("D7").value = new Date("2025-09-17T00:00:00.000Z");

  await workbook.xlsx.writeFile(filePath);
  return { directory, filePath };
}

test("builds an auditable manifest while preserving workbook row grain", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));

  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const bytes = await readFile(fixture.filePath);
  const expectedHash = createHash("sha256").update(bytes).digest("hex");

  assert.equal(inspected.filePath, path.resolve(fixture.filePath));
  assert.equal(inspected.sourceFilename, "Dunn Daily Report.xlsx");
  assert.equal(inspected.sourceSha256, expectedHash);
  assert.equal(inspected.reportAsOf, "2026-09-15");
  assert.equal(inspected.comparisonStartDate, "2025-01-06");
  assert.equal(inspected.comparisonThroughDate, "2025-09-16");
  assert.equal(inspected.rows.length, 4);

  assert.deepEqual(inspected.rows[0], {
    sourceRowNumber: 3,
    sourceLocation: "006 Freight House",
    sourceLocationKey: "store:6",
    storeNumber: 6,
    businessDate: "2025-01-06",
    netSales: "1234.57",
    transCount: 1234,
    isComp: true,
  });
  assert.deepEqual(inspected.rows[1], {
    sourceRowNumber: 4,
    sourceLocation: "006 Freight House",
    sourceLocationKey: "store:6",
    storeNumber: 6,
    businessDate: "2025-01-06",
    netSales: "5.20",
    transCount: 2,
    isComp: true,
  });
  assert.deepEqual(inspected.rows[2], {
    sourceRowNumber: 5,
    sourceLocation: "H\u00e9\u00e0dquarters Lab",
    sourceLocationKey: "label:headquarters-lab",
    storeNumber: null,
    businessDate: "2025-04-24",
    netSales: "2.10",
    transCount: 1,
    isComp: false,
  });
  assert.deepEqual(inspected.rows[3], {
    sourceRowNumber: 6,
    sourceLocation: "219 St Michael",
    sourceLocationKey: "store:219",
    storeNumber: 219,
    businessDate: "2025-09-16",
    netSales: "3308.62",
    transCount: 234,
    isComp: true,
  });

  const manifest = buildDunnWorkbookImportManifest(
    inspected.rows.map((row) => ({
      ...row,
      storeId: row.storeNumber,
      mappingStatus: row.storeNumber == null ? "unmapped" : "mapped",
    })),
    {
      sourceBackedMappedStoreDays: 2,
      zeroValueWorkbookOnlyStoreDays: 0,
    },
  );
  assert.match(manifest.normalizedSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    { ...manifest, normalizedSha256: "<sha256>" },
    {
      schemaVersion: 1,
      normalizedSha256: "<sha256>",
      mappedStoreDays: 2,
      mappedStoreCount: 2,
      duplicateMappedRows: 1,
      sourceBackedMappedStoreDays: 2,
      zeroValueWorkbookOnlyStoreDays: 0,
      mappedNetSales: "4548.39",
      mappedTransactions: 1470,
      compMappedRows: 3,
      compStoreCount: 2,
      compNetSales: "4548.39",
      compTransactions: 1470,
      unmappedLocationCount: 1,
      unmappedNetSales: "2.10",
      unmappedTransactions: 1,
      compRosterMismatches: [],
    },
  );
});

test("rejects a workbook whose source headers drift from the import contract", async (context) => {
  const fixture = await createWorkbookFixture({
    netSalesHeader: "Sales",
  });
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));

  await assert.rejects(
    inspectDunnWorkbook(fixture.filePath),
    /Daily Sales Source Data column 2 must be Net Sales; received Sales/,
  );
});

test("rejects an impossible comparison window before producing a manifest", async (context) => {
  const fixture = await createWorkbookFixture({
    comparisonStart: new Date("2025-09-17T00:00:00.000Z"),
  });
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));

  await assert.rejects(
    inspectDunnWorkbook(fixture.filePath),
    /workbook comparison dates are inconsistent/,
  );
});

test("rejects impossible source dates and unknown comp labels", async (context) => {
  const invalidDate = await createWorkbookFixture({
    firstComparisonDate: "2025-02-31",
  });
  const invalidComp = await createWorkbookFixture({
    firstCompIndicator: "Comparable",
  });
  context.after(() =>
    Promise.all(
      [invalidDate.directory, invalidComp.directory].map((directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
    ),
  );

  await assert.rejects(
    inspectDunnWorkbook(invalidDate.filePath),
    /Daily Sales Source Data!D3 is not a supported Excel date/,
  );
  await assert.rejects(
    inspectDunnWorkbook(invalidComp.filePath),
    /Daily Sales Source Data!L3 has unsupported comp indicator: Comparable/,
  );
});

test("rejects blank source metrics instead of coercing them to zero", async (context) => {
  const blankSales = await createWorkbookFixture({
    blankFirstNetSales: true,
  });
  const blankTransactions = await createWorkbookFixture({
    blankFirstCheckCount: true,
  });
  context.after(() =>
    Promise.all(
      [blankSales.directory, blankTransactions.directory].map((directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
    ),
  );

  await assert.rejects(
    inspectDunnWorkbook(blankSales.filePath),
    /Daily Sales Source Data!B3 is blank/,
  );
  await assert.rejects(
    inspectDunnWorkbook(blankTransactions.filePath),
    /Daily Sales Source Data!C3 is blank/,
  );
});

test("requires explicit, environment-safe import arguments", () => {
  assert.deepEqual(parseDunnWorkbookImportArgs(["report.xlsx", "--dry-run"]), {
    filePath: "report.xlsx",
    options: {
      dryRun: true,
      allowProduction: false,
      allowRollback: false,
      syncCompRoster: false,
    },
  });
  assert.deepEqual(
    parseDunnWorkbookImportArgs(["report.xlsx", "--sync-comp-roster"]),
    {
      filePath: "report.xlsx",
      options: {
        dryRun: false,
        allowProduction: false,
        allowRollback: false,
        syncCompRoster: true,
      },
    },
  );
  assert.throws(
    () => parseDunnWorkbookImportArgs(["report.xlsx", "--dry-rnu"]),
    /unknown argument: --dry-rnu/,
  );
  assert.doesNotThrow(() =>
    assertDunnWorkbookImportEnvironment(
      { APP_ENV: "development" },
      { dryRun: true, allowProduction: false },
    ),
  );
  assert.throws(
    () =>
      assertDunnWorkbookImportEnvironment(
        { APP_ENV: "development" },
        { dryRun: false, allowProduction: false },
      ),
    /require APP_ENV=staging/,
  );
  assert.throws(
    () =>
      assertDunnWorkbookImportEnvironment(
        { NODE_ENV: "production" },
        { dryRun: false, allowProduction: false },
      ),
    /require the explicit --allow-production flag/,
  );
  assert.doesNotThrow(() =>
    assertDunnWorkbookImportEnvironment(
      { APP_ENV: "production" },
      { dryRun: false, allowProduction: true },
    ),
  );
});

test("dry-run reports workbook comp membership that differs from the serving roster", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      if (normalized.includes("FROM public.stores")) {
        return {
          rows: [
            { id: 600, store_number: 6, comp: false },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  const result = await importDunnWorkbook(inspected, {
    dryRun: true,
    allowProduction: false,
    allowRollback: false,
    syncCompRoster: false,
  });

  assert.deepEqual(result.manifest.compRosterMismatches, [
    { storeNumber: 6, databaseComp: false, workbookComp: true },
  ]);
});

test("rejects inconsistent comp indicators for one workbook store", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const duplicateStoreRow = inspected.rows.find(
    (row) => row.sourceRowNumber === 4,
  );
  assert.ok(duplicateStoreRow);
  duplicateStoreRow.isComp = false;
  const client = {
    query: async () => ({
      rows: [
        { id: 600, store_number: 6, comp: true },
        { id: 21900, store_number: 219, comp: true },
      ],
      rowCount: 2,
    }),
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  await assert.rejects(
    importDunnWorkbook(inspected, {
      dryRun: true,
      allowProduction: false,
      allowRollback: false,
      syncCompRoster: true,
    }),
    /inconsistent comp indicators for store 6/,
  );
});

test("rejects a nonzero workbook store-day with no reconcilable source row", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      if (normalized.includes("FROM public.stores")) {
        return {
          rows: [
            { id: 600, store_number: 6, comp: true },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      if (normalized.startsWith("WITH workbook_keys AS")) {
        return {
          rows: [
            {
              store_number: 219,
              business_date: "2025-09-16",
              has_nonzero: true,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  await assert.rejects(
    importDunnWorkbook(inspected, {
      dryRun: true,
      allowProduction: false,
      allowRollback: false,
      syncCompRoster: false,
    }),
    /1 nonzero workbook store-days have neither a Plum nor check source row.*#219 on 2025-09-16/,
  );
});

test("write import requires explicit approval before synchronizing the comp roster", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      calls.push(normalized);
      if (normalized.includes("FROM public.stores")) {
        return {
          rows: [
            { id: 600, store_number: 6, comp: false },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  await assert.rejects(
    importDunnWorkbook(inspected, {
      dryRun: false,
      allowProduction: false,
      allowRollback: false,
      syncCompRoster: false,
    }),
    /differ from public\.stores for: 6.*--sync-comp-roster/,
  );
  assert.equal(calls.includes("BEGIN"), true);
  assert.equal(calls.includes("ROLLBACK"), true);
  assert.equal(
    calls.some((sql) => sql.startsWith("UPDATE public.stores")),
    false,
  );
});

test("activates the batch and historical rebuild in one transaction", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const calls: string[] = [];
  let refreshParams: readonly unknown[] | undefined;
  let compSyncParams: readonly unknown[] | undefined;
  let storeSelect = "";
  const client = {
    query: async (sql: string, params?: readonly unknown[]) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      calls.push(normalized);
      if (normalized.includes("FROM public.stores")) {
        storeSelect = normalized;
        return {
          rows: [
            { id: 600, store_number: 6, comp: false },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      if (normalized.startsWith("UPDATE public.stores")) {
        compSyncParams = params;
        return { rows: [], rowCount: 1 };
      }
      if (
        normalized.includes("status = 'active'") &&
        normalized.endsWith("FOR UPDATE")
      ) {
        return {
          rows: [
            {
              id: 80,
              report_as_of: "2026-09-08",
              comparison_start_date: "2024-12-30",
              comparison_through_date: "2025-09-09",
            },
          ],
          rowCount: 1,
        };
      }
      if (
        normalized.includes(
          "FROM public.dunn_daily_report_reference_batches",
        ) &&
        normalized.includes("FOR UPDATE")
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (
        normalized.startsWith(
          "INSERT INTO public.dunn_daily_report_reference_batches",
        )
      ) {
        return { rows: [{ id: 91 }], rowCount: 1 };
      }
      if (normalized.startsWith("WITH source_keys AS")) {
        refreshParams = params;
        return { rows: [], rowCount: 3 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  };
  const mutablePool = pool as unknown as {
    connect: () => Promise<typeof client>;
  };
  const originalConnect = pool.connect;
  mutablePool.connect = async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  const result = await importDunnWorkbook(inspected, {
    dryRun: false,
    allowProduction: false,
    allowRollback: false,
    syncCompRoster: true,
  });

  assert.equal(result.batchId, 91);
  assert.equal(result.refreshedRows, 3);
  assert.equal(result.existing, false);
  const activateIndex = calls.findIndex((sql) =>
    sql.includes("SET status = 'active'"),
  );
  const compSyncIndex = calls.findIndex((sql) =>
    sql.startsWith("UPDATE public.stores"),
  );
  const refreshIndex = calls.findIndex((sql) =>
    sql.startsWith("WITH source_keys AS"),
  );
  const commitIndex = calls.indexOf("COMMIT");
  assert.ok(activateIndex > calls.indexOf("BEGIN"));
  assert.ok(compSyncIndex > calls.indexOf("BEGIN"));
  assert.ok(activateIndex > compSyncIndex);
  assert.ok(refreshIndex > activateIndex);
  assert.ok(commitIndex > refreshIndex);
  assert.equal(calls.includes("ROLLBACK"), false);
  assert.match(storeSelect, /FOR UPDATE$/);
  assert.deepEqual(JSON.parse(String(compSyncParams?.[0])), [
    { store_id: 600, workbook_comp: true },
  ]);
  assert.equal(compSyncParams?.[1], "dunn_brothers");
  assert.deepEqual(result.manifest.compRosterMismatches, [
    { storeNumber: 6, databaseComp: false, workbookComp: true },
  ]);
  assert.deepEqual(refreshParams, [
    "dunn_brothers",
    "2024-12-30",
    "2025-09-16",
  ]);
});

test("rolls back an approved comp-roster sync when batch activation fails", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      calls.push(normalized);
      if (normalized.includes("FROM public.stores")) {
        return {
          rows: [
            { id: 600, store_number: 6, comp: false },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      if (
        normalized.includes("status = 'active'") &&
        normalized.endsWith("FOR UPDATE")
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (normalized.startsWith("UPDATE public.stores")) {
        return { rows: [], rowCount: 1 };
      }
      if (normalized.includes("source_sha256 = $2")) {
        throw new Error("injected activation failure");
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  await assert.rejects(
    importDunnWorkbook(inspected, {
      dryRun: false,
      allowProduction: false,
      allowRollback: false,
      syncCompRoster: true,
    }),
    /injected activation failure/,
  );
  assert.equal(
    calls.some((sql) => sql.startsWith("UPDATE public.stores")),
    true,
  );
  assert.equal(calls.includes("ROLLBACK"), true);
  assert.equal(calls.includes("COMMIT"), false);
});

test("re-importing the active workbook hash reuses its batch and rebuilds serving rows", async (context) => {
  const fixture = await createWorkbookFixture();
  context.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const inspected = await inspectDunnWorkbook(fixture.filePath);
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      calls.push(normalized);
      if (normalized.includes("FROM public.stores")) {
        return {
          rows: [
            { id: 600, store_number: 6, comp: true },
            { id: 21900, store_number: 219, comp: true },
          ],
          rowCount: 2,
        };
      }
      if (
        normalized.includes("status = 'active'") &&
        normalized.endsWith("FOR UPDATE")
      ) {
        return {
          rows: [
            {
              id: 91,
              report_as_of: "2026-09-15",
              comparison_start_date: "2025-01-06",
              comparison_through_date: "2025-09-16",
            },
          ],
          rowCount: 1,
        };
      }
      if (normalized.includes("source_sha256 = $2")) {
        return { rows: [{ id: 91, status: "active" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  };
  const originalConnect = pool.connect;
  (pool as unknown as { connect: () => Promise<typeof client> }).connect =
    async () => client;
  context.after(() => {
    (pool as unknown as { connect: typeof pool.connect }).connect =
      originalConnect;
  });

  const result = await importDunnWorkbook(inspected, {
    dryRun: false,
    allowProduction: false,
    allowRollback: false,
    syncCompRoster: false,
  });

  assert.equal(result.batchId, 91);
  assert.equal(result.existing, true);
  assert.equal(result.refreshedRows, 1);
  assert.equal(calls.includes("COMMIT"), true);
  assert.equal(
    calls.some((sql) => sql.startsWith("WITH source_keys AS")),
    true,
  );
  assert.equal(
    calls.some((sql) => sql.includes("SET status = 'active'")),
    false,
  );
});
