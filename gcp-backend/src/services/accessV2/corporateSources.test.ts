import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { adapterExecution } from "./adapterTestSupport";
import { runWithAccessExecution, type AccessExecution } from "./runtime";
import { canReadAccessModule } from "./readBoundary";

test("read overrides require exact module/action/brand and a wholly accessible history", () => {
  const base = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: null, endDateExclusive: null },
  ]);
  const execution: AccessExecution = {
    ...base,
    operation: {
      kind: "module",
      operationId: "fixture",
      moduleId: "cogs-items",
      action: "read",
      brandKey: "rusty_taco",
      scopeAdapter: "cogs-item-pricing",
    },
  };
  runWithAccessExecution(execution, () => {
    assert.equal(canReadAccessModule("cogs-items", "rusty_taco"), true);
    assert.equal(canReadAccessModule("daily-reports", "rusty_taco"), false);
    assert.equal(canReadAccessModule("cogs-items", "dunn_brothers"), false);
  });
  runWithAccessExecution(
    {
      ...execution,
      operation: {
        ...execution.operation,
        action: "run",
      } as AccessExecution["operation"],
    },
    () => assert.equal(canReadAccessModule("cogs-items", "rusty_taco"), false),
  );
  runWithAccessExecution(
    { ...execution, scopes: adapterExecution().scopes },
    () => assert.equal(canReadAccessModule("cogs-items", "rusty_taco"), false),
  );
  assert.equal(canReadAccessModule("cogs-items", "rusty_taco"), false);
});

test("receipt source retains brand/store/date filters and cannot reuse an unsafe platform metadata cache", async () => {
  const localRequire = createRequire(__filename);
  const athenaId = localRequire.resolve("../athena/athena.service");
  const serviceId = localRequire.resolve("../cogs/cogs.service");
  const repositoryId = localRequire.resolve("../../repositories/cogs.repo");
  const repository = localRequire(repositoryId);
  const previousRepository = localRequire.cache[repositoryId];
  localRequire.cache[repositoryId] = {
    id: repositoryId,
    filename: repositoryId,
    loaded: true,
    exports: {
      ...repository,
      getCogsItemById: async () => ({ brand_key: "dunn_brothers" }),
    },
  } as NodeModule;
  const previous = localRequire.cache[athenaId];
  let branded = false;
  const queries: string[] = [];
  localRequire.cache[athenaId] = {
    id: athenaId,
    filename: athenaId,
    loaded: true,
    exports: {
      runAthenaQuery: async (sql: string) => {
        queries.push(sql);
        return sql.includes("information_schema.columns")
          ? [
              "busi_date",
              "site_id",
              "button_name",
              "qty",
              "amount",
              "check_id",
              ...(branded ? ["restaurant"] : []),
            ].map((column_name) => ({ column_name }))
          : [];
      },
    },
  } as NodeModule;
  const base = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: null, endDateExclusive: null },
  ]);
  const reporting = {
    ...base,
    context: {
      kind: "staff",
      contextKey: "staff",
      userId: 1,
      revision: "1",
      profile: {
        id: "fixture",
        userId: 1,
        profileKind: "corporate_viewer",
        brandMode: "all",
        brandKeys: [],
        moduleGrants: [],
        isActive: true,
        revision: 1,
      },
    },
  } as AccessExecution;
  const input = {
    brandKey: "rusty_taco",
    storeIdNums: [1],
    storeIdNum: 1,
    businessDate: "2026-10-01",
    receiptKey: "check'one",
  };
  try {
    delete localRequire.cache[serviceId];
    let service = localRequire("../cogs/cogs.service");
    await runWithAccessExecution(base, () =>
      service.getCogsReceiptDetail(input),
    );
    const queryCount = queries.length;
    await assert.rejects(
      runWithAccessExecution(reporting, () =>
        service.getCogsReceiptDetail(input),
      ),
      /cannot enforce brand access/,
    );
    assert.equal(
      queries.length,
      queryCount,
      "a warmed unsafe source must not query any receipt",
    );
    branded = true;
    delete localRequire.cache[serviceId];
    service = localRequire("../cogs/cogs.service");
    await runWithAccessExecution(reporting, () =>
      service.getCogsReceiptDetail(input),
    );
    const sql = queries.at(-1)!;
    assert.match(
      sql,
      /LOWER\(TRIM\(CAST\(restaurant AS varchar\)\)\) = 'rusty_taco'/,
    );
    assert.match(sql, /= DATE '2026-10-01'/);
    assert.match(sql, /check''one/);
    assert.match(sql, / = 1\b/);
    const after = queries.length;
    await assert.rejects(
      runWithAccessExecution(reporting, () =>
        service.getCogsReceiptDetail({ ...input, storeIdNum: 999 }),
      ),
      /outside your accessible scope/,
    );
    assert.equal(queries.length, after);
    await assert.rejects(
      runWithAccessExecution(reporting, () =>
        service.getCogsComboItemReceiptExamples({
          brandKey: "rusty_taco",
          storeIdNums: [1],
          startDate: "2026-10-01",
          endDate: "2026-10-02",
          cogsItemId: 99,
        }),
      ),
      /does not exist for the brand/,
    );
    assert.equal(
      queries.length,
      after,
      "a foreign item must not open a receipt query",
    );
  } finally {
    if (previous) localRequire.cache[athenaId] = previous;
    else delete localRequire.cache[athenaId];
    if (previousRepository)
      localRequire.cache[repositoryId] = previousRepository;
    else delete localRequire.cache[repositoryId];
    delete localRequire.cache[serviceId];
  }
});

test("SiteZeus records are absent from frontend source/public assets and types contain no executable dataset", async () => {
  const frontend = path.resolve(__dirname, "../../../../gcp-frontend");
  async function inspect(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await inspect(file);
      else if (/\.(?:ts|tsx|js|json|csv|html)$/.test(entry.name)) {
        const contents = await readFile(file, "utf8");
        assert.doesNotMatch(
          contents,
          /15234147|22098451\.07/,
          `Private SiteZeus record/statistic in ${file}`,
        );
        assert.doesNotMatch(
          contents,
          /services\/siteZeus\/siteZeusData/,
          `Backend dataset imported by ${file}`,
        );
      }
    }
  }
  await inspect(path.join(frontend, "src"));
  await inspect(path.join(frontend, "public"));
  const types = await readFile(
    path.join(frontend, "src/features/siteZeus/data/siteZeusData.ts"),
    "utf8",
  );
  assert.doesNotMatch(types, /export\s+(?:const|let|var|function|class)/);
});
