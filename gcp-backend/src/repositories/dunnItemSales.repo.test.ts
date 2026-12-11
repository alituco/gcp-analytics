import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { PoolClient } from "pg";

const testRequire = createRequire(__filename);
let statements: string[] = [];
let auditArgs: unknown[][] = [];
let failAudit = false;
let releases = 0;
let row: Record<string, unknown>;

const fixture = () => ({
  id: "5",
  name: "Bakery Pilot",
  version: 1,
  items: [{ itemId: "100", itemName: "Muffin", buttonNames: ["Muffin"] }],
  default_store_ids: [109],
  created_at: new Date("2026-10-01T00:00:00Z"),
  updated_at: new Date("2026-10-01T00:00:00Z"),
  created_by_email: "creator@example.test",
  updated_by_email: "creator@example.test",
  archived_at: null,
});

const client = {
  async query(sql: string, args: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    statements.push(normalized);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(normalized))
      return { rows: [] };
    if (normalized.startsWith("SELECT DISTINCT ltrim(store_key")) {
      return {
        rows: (args[0] as string[])
          .filter((id) => id !== "999")
          .map((id) => ({ store_number: id })),
      };
    }
    if (
      normalized.startsWith("SELECT") &&
      normalized.includes("dunn_item_sales_groups")
    )
      return { rows: [row] };
    if (normalized.startsWith("INSERT INTO public.dunn_item_sales_groups")) {
      return {
        rows: [
          {
            ...fixture(),
            name: args[0],
            items: JSON.parse(String(args[1])),
            default_store_ids: args[2],
            created_by_email: args[4],
            updated_by_email: args[4],
          },
        ],
      };
    }
    if (
      normalized.startsWith("UPDATE public.dunn_item_sales_groups SET name")
    ) {
      return {
        rows: [
          {
            ...row,
            name: args[1],
            items: JSON.parse(String(args[2])),
            default_store_ids: args[3],
            version: Number(row.version) + 1,
            updated_by_email: args[5],
          },
        ],
      };
    }
    if (
      normalized.startsWith(
        "UPDATE public.dunn_item_sales_groups SET archived_at",
      )
    ) {
      return {
        rows: [
          {
            ...row,
            version: Number(row.version) + 1,
            archived_at: new Date("2026-10-30T00:00:00Z"),
            updated_by_email: args[2],
          },
        ],
      };
    }
    if (
      normalized.startsWith("INSERT INTO public.dunn_item_sales_group_audit")
    ) {
      auditArgs.push(args);
      if (failAudit) throw new Error("audit insert failed");
      return { rows: [] };
    }
    throw new Error(`Unexpected test query: ${normalized}`);
  },
  release() {
    releases += 1;
  },
} as unknown as PoolClient;
const dbFilename = testRequire.resolve("../config/db");
testRequire.cache[dbFilename] = {
  id: dbFilename,
  filename: dbFilename,
  loaded: true,
  exports: {
    pool: {
      connect: async () => client,
      query: async (sql: string, args: unknown[]) => {
        assert.match(sql, /FROM serving\.dunn_xformity_item_mappings/);
        assert.deepEqual(args, [["906001"]]);
        return {
          rows: [
            {
              code: "906001",
              name: "Test Biscuit",
              plum_item_id: "91",
              plum_button_name: "TestBiscuit",
            },
          ],
        };
      },
    },
  },
} as NodeModule;
let reportStoreIds: number[] | null = [109, 110, 111];
let rosterCalls = 0;
const reportFilename = testRequire.resolve("./reportDelivery.repo");
testRequire.cache[reportFilename] = {
  id: reportFilename,
  filename: reportFilename,
  loaded: true,
  exports: {
    getReportDeliveryConfig: async (brand: string, report: string) => {
      assert.equal(brand, "dunn_brothers");
      assert.equal(report, "plum_daily_sales");
      return reportStoreIds === null
        ? null
        : { selectedStoreIds: reportStoreIds };
    },
  },
} as NodeModule;
const rosterFilename = testRequire.resolve("./dunnDailyReport.repo");
testRequire.cache[rosterFilename] = {
  id: rosterFilename,
  filename: rosterFilename,
  loaded: true,
  exports: {
    listDunnDailyReportStores: async (includeInactive = false) => {
      rosterCalls += 1;
      assert.equal(includeInactive, false, "Use the DSR's active-only roster");
      return [
        { storeIdNum: 109, displayName: "Zeta" },
        { storeIdNum: 111, displayName: "Alpha" },
        { storeIdNum: 112, displayName: "Not on DSR checklist" },
      ];
    },
  },
} as NodeModule;
const repository = testRequire(
  "./dunnItemSales.repo",
) as typeof import("./dunnItemSales.repo");
const actor = { id: 7, email: "editor@example.test" };
const input = () => ({
  name: "Bakery Pilot",
  items: fixture().items,
  defaultStoreIds: [109],
});

test.beforeEach(() => {
  reportStoreIds = [109, 110, 111];
  rosterCalls = 0;
  statements = [];
  auditArgs = [];
  failAudit = false;
  releases = 0;
  row = fixture();
});

test("rejects overlapping ID/name matches, pending wildcard overlap, unsafe text and invalid stores", () => {
  const selected = fixture().items[0];
  for (const items of [
    [selected, selected],
    [selected, { ...selected, buttonNames: [] }],
    [{ ...selected, buttonNames: [] }, selected],
  ]) {
    assert.throws(
      () => repository.normalizeDunnItemSelections(items),
      /more than once|overlapping/,
    );
  }
  assert.throws(
    () =>
      repository.normalizeDunnItemSalesGroupInput({
        ...input(),
        name: "bad\nname",
      }),
    /control characters/,
  );
  assert.throws(
    () =>
      repository.normalizeDunnItemSalesGroupInput({
        ...input(),
        defaultStoreIds: [-109],
      }),
    /positive integers/,
  );
  assert.throws(
    () =>
      repository.normalizeDunnItemSelections([
        { ...selected, itemId: "100'); DROP" },
      ]),
    /Item IDs/,
  );
});

test("keeps distinct exact-name variants and planned IDs without broad matching", () => {
  const selections = repository.normalizeDunnItemSelections([
    ...fixture().items,
    {
      itemId: "100",
      itemName: "Large Muffin",
      buttonNames: [" Large Muffin "],
    },
    { itemId: "200", itemName: "New bakery item", buttonNames: [] },
  ]);
  assert.equal(selections.length, 3);
  assert.deepEqual(selections[1].buttonNames, [" Large Muffin "]);
  assert.deepEqual(selections[2].buttonNames, []);
});

test("create commits the actor and group snapshot together with its history", async () => {
  const result = await repository.createDunnItemSalesGroup(input(), actor);
  assert.equal(result.createdByEmail, actor.email);
  assert.equal(auditArgs.length, 1);
  assert.deepEqual(auditArgs[0].slice(0, 5), [5, 1, "created", 7, actor.email]);
  assert.equal(auditArgs[0][6], null);
  assert.deepEqual(JSON.parse(String(auditArgs[0][7])), result);
  assert.equal(statements.at(-1), "COMMIT");
  assert.equal(releases, 1);
});

test("a different user may edit a shared group and history preserves both versions", async () => {
  const result = await repository.updateDunnItemSalesGroup(
    5,
    1,
    { ...input(), name: "Bakery Test", defaultStoreIds: [109, 120] },
    actor,
  );
  assert.equal(result.version, 2);
  assert.equal(result.createdByEmail, "creator@example.test");
  assert.equal(result.updatedByEmail, actor.email);
  assert.equal(auditArgs[0][2], "updated");
  const changes = JSON.parse(String(auditArgs[0][5])) as string[];
  assert.ok(changes.some((change) => change.includes("Renamed")));
  assert.ok(changes.some((change) => change.includes("#120")));
  assert.equal(JSON.parse(String(auditArgs[0][6])).version, 1);
  assert.equal(JSON.parse(String(auditArgs[0][7])).version, 2);
  assert.ok(statements.some((sql) => sql.endsWith("FOR UPDATE")));
});

test("a stale editor cannot overwrite another user's change", async () => {
  row.version = 2;
  await assert.rejects(
    repository.updateDunnItemSalesGroup(
      5,
      1,
      { ...input(), name: "Stale name" },
      actor,
    ),
    (error: unknown) =>
      error instanceof repository.DunnItemSalesRepositoryError &&
      error.code === "conflict",
  );
  assert.equal(
    statements.some((sql) => sql.startsWith("UPDATE")),
    false,
  );
  assert.equal(auditArgs.length, 0);
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("an audit failure rolls back the group write", async () => {
  failAudit = true;
  await assert.rejects(
    repository.updateDunnItemSalesGroup(
      5,
      1,
      { ...input(), name: "Changed" },
      actor,
    ),
    /audit insert failed/,
  );
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE")));
  assert.equal(statements.includes("COMMIT"), false);
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.equal(releases, 1);
});

test("a group cannot be created if its audit fails or its store is not a Dunn store", async () => {
  failAudit = true;
  await assert.rejects(
    repository.createDunnItemSalesGroup(input(), actor),
    /audit insert failed/,
  );
  assert.equal(statements.at(-1), "ROLLBACK");
  statements = [];
  failAudit = false;
  await assert.rejects(
    repository.createDunnItemSalesGroup(
      { ...input(), defaultStoreIds: [999] },
      actor,
    ),
    /not Dunn Brothers/,
  );
  assert.equal(
    statements.some((sql) => sql.startsWith("INSERT")),
    false,
  );
});

test("archive keeps its complete snapshot and logs the person who archived it", async () => {
  const result = await repository.archiveDunnItemSalesGroup(5, 1, actor);
  assert.ok(result.archivedAt);
  assert.deepEqual(result.items, fixture().items);
  assert.equal(auditArgs[0][2], "archived");
  assert.equal(auditArgs[0][4], actor.email);
  assert.equal(
    statements.some((sql) => sql.startsWith("DELETE")),
    false,
  );
});

test("an unchanged save does not create a misleading history entry", async () => {
  const result = await repository.updateDunnItemSalesGroup(
    5,
    1,
    input(),
    actor,
  );
  assert.equal(result.version, 1);
  assert.equal(auditArgs.length, 0);
  assert.equal(statements.at(-1), "COMMIT");
});

test("changed exact matches, labels and ordering appear in the change summary", () => {
  const before = {
    id: 5,
    name: "Bakery",
    version: 1,
    items: fixture().items,
    defaultStoreIds: [109],
    createdAt: "now",
    updatedAt: "now",
    createdByEmail: actor.email,
    updatedByEmail: actor.email,
    archivedAt: null,
  };
  const changes = repository.dunnItemSalesRepositoryTestUtils.describeChanges(
    before,
    {
      ...before,
      items: [{ ...before.items[0], buttonNames: ["NEW Muffin"] }],
    },
  );
  assert.equal(changes.length, 2);
  assert.ok(changes[0].includes("Removed"));
  assert.ok(changes[1].includes("Added"));
});

test("store selector intersects active DSR checklist with user permissions", async () => {
  assert.deepEqual(
    await repository.listDunnItemSalesStores([109, 110, 111, 112]),
    [
      { id: 111, name: "Alpha" },
      { id: 109, name: "Zeta" },
    ],
  );
  assert.deepEqual(await repository.listDunnItemSalesStores([109, 110, 112]), [
    { id: 109, name: "Zeta" },
  ]);
  reportStoreIds = [111];
  assert.deepEqual(await repository.listDunnItemSalesStores([109, 111]), [
    { id: 111, name: "Alpha" },
  ]);
});

test("missing or empty DSR checklist never exposes the full store roster", async () => {
  reportStoreIds = null;
  assert.deepEqual(await repository.listDunnItemSalesStores([109]), []);
  reportStoreIds = [];
  assert.deepEqual(await repository.listDunnItemSalesStores([109]), []);
});

test("no permitted stores returns an empty selector without reading the roster", async () => {
  assert.deepEqual(await repository.listDunnItemSalesStores([]), []);
  assert.equal(rosterCalls, 0);
});

test("shared groups preserve the code system when Plum and xFormity have the same number", async () => {
  const raw = { itemId: "2778", itemName: "Item 2778", buttonNames: [] };
  const mapped = {
    itemId: "xf:2778",
    itemName: "Croissant",
    buttonNames: ["Croissant"],
  };
  const result = await repository.createDunnItemSalesGroup(
    { ...input(), items: [raw, mapped] },
    actor,
  );
  assert.deepEqual(result.items, [raw, mapped]);
  assert.deepEqual(JSON.parse(String(auditArgs[0][7])).items, [raw, mapped]);
  assert.throws(() =>
    repository.normalizeDunnItemSelections([
      { ...mapped, buttonNames: ["Different product"] },
    ]),
  );
  assert.throws(() =>
    repository.normalizeDunnItemSelections([
      { ...mapped, itemId: "xf:999999999" },
    ]),
  );
});

test("group creation, edits and audit snapshots use the published xFormity name", async () => {
  const item = {
    itemId: "xf:906001",
    itemName: "Typed label",
    buttonNames: ["Test Biscuit"],
  };
  const wanted = [{ ...item, itemName: "Test Biscuit" }];
  const group = { ...input(), items: [item] };
  const created = await repository.createDunnItemSalesGroup(group, actor);
  const updated = await repository.updateDunnItemSalesGroup(5, 1, group, actor);
  assert.deepEqual(created.items, wanted);
  assert.deepEqual(updated.items, wanted);
  for (const audit of auditArgs)
    assert.deepEqual(JSON.parse(String(audit[7])).items, wanted);
  await assert.rejects(
    repository.createDunnItemSalesGroup(
      { ...group, items: [{ ...item, buttonNames: ["Wrong"] }] },
      actor,
    ),
    /matching xFormity product/,
  );
});
