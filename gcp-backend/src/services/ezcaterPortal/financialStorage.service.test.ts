import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Pool } from "pg";
import {
  financialPaymentDetail,
  importFinancialSnapshot,
  listFinancialPayments,
} from "./financialStorage.service";

type SavedState = {
  payments: Map<string, unknown[]>;
  orders: Map<string, unknown[]>;
  ads: Map<string, unknown[]>;
};
const SOURCE_SNAPSHOT_ID = "22222222-2222-4222-8222-222222222222";

// Transaction-aware fake: verifies atomic replacement and rollback without any
// environment loading, database connection, or network access.
class FakeDatabase {
  state: SavedState = {
    payments: new Map(),
    orders: new Map(),
    ads: new Map(),
  };
  queries: { sql: string; params: unknown[] }[] = [];
  connections = 0;
  releases = 0;
  paymentWrites = 0;
  failOrderInsert = false;
  sourceArchives = new Map<
    string,
    {
      paymentId: string;
      uploaded: boolean;
      manifestSha256: string;
      files: Record<string, string>;
    }
  >();
  private previous: SavedState | undefined;
  pool = {
    connect: async () => {
      this.connections++;
      return {
        query: this.query,
        release: () => {
          this.releases++;
        },
      };
    },
    query: (...args: [string, unknown[]?]) => this.query(...args),
  } as unknown as Pool;

  query = async (sql: string, params: unknown[] = []) => {
    this.queries.push({ sql, params });
    if (sql.startsWith("BEGIN")) this.previous = structuredClone(this.state);
    else if (sql === "COMMIT") this.previous = undefined;
    else if (sql === "ROLLBACK") {
      if (this.previous) this.state = this.previous;
      this.previous = undefined;
    } else if (
      sql.startsWith("SELECT id FROM public.ezcater_portal_source_snapshots")
    ) {
      assert.match(sql, /upload_status='uploaded'/);
      assert.match(sql, /manifest_sha256=\$3/);
      assert.match(sql, /jsonb_each_text\(\$4::jsonb\)/);
      assert.match(sql, /FOR SHARE/);
      const archive = this.sourceArchives.get(String(params[0]));
      const hashes = JSON.parse(String(params[3])) as Record<string, string>;
      const matches =
        archive?.uploaded &&
        archive.paymentId === params[1] &&
        archive.manifestSha256 === params[2] &&
        Object.entries(hashes).every(
          ([filename, hash]) => archive.files[filename] === hash,
        );
      return {
        rows: matches ? [{ id: params[0] }] : [],
        rowCount: matches ? 1 : 0,
      };
    } else if (
      sql.startsWith(
        "UPDATE public.ezcater_portal_payments SET source_snapshot_id=",
      )
    ) {
      const existing = this.state.payments.get(String(params[0]));
      assert.ok(existing);
      assert.equal(sql.includes("updated_at"), false);
      existing[17] = params[1];
      return { rows: [], rowCount: 1 };
    } else if (sql.startsWith("INSERT INTO public.ezcater_portal_payments")) {
      const existing = this.state.payments.get(String(params[0]));
      if (
        existing &&
        (Date.parse(String(existing[15])) > Date.parse(String(params[15])) ||
          (existing[12] === params[12] && existing[13] === params[13]))
      )
        return { rows: [], rowCount: 0 };
      this.state.payments.set(String(params[0]), params);
      this.paymentWrites++;
      return { rows: [{ payment_id: params[0] }], rowCount: 1 };
    } else if (sql.startsWith("SELECT manifest_sha256=$2")) {
      assert.match(sql, /FOR UPDATE$/);
      const existing = this.state.payments.get(String(params[0]));
      return {
        rows: existing
          ? [
              {
                identical:
                  existing[12] === params[1] && existing[13] === params[2],
                newer:
                  Date.parse(String(existing[15])) >
                  Date.parse(String(params[3])),
              },
            ]
          : [],
        rowCount: existing ? 1 : 0,
      };
    } else if (sql.startsWith("SELECT manifest_sha256=")) {
      const existing = this.state.payments.get(String(params[0]));
      return {
        rows: existing
          ? [
              {
                identical:
                  existing[12] === params[2] && existing[13] === params[3],
                newer:
                  Date.parse(String(existing[15])) >
                  Date.parse(String(params[1])),
              },
            ]
          : [],
        rowCount: existing ? 1 : 0,
      };
    } else if (sql.startsWith("DELETE FROM")) {
      const rows = sql.includes("payment_orders")
        ? this.state.orders
        : this.state.ads;
      for (const [key, values] of rows)
        if (values[0] === params[0]) rows.delete(key);
    } else if (
      sql.startsWith("INSERT INTO public.ezcater_portal_payment_orders")
    ) {
      if (this.failOrderInsert) throw new Error("simulated insert failure");
      this.state.orders.set(`${params[0]}:${params[1]}`, params);
    } else if (
      sql.startsWith("INSERT INTO public.ezcater_portal_payment_ad_spend")
    ) {
      this.state.ads.set(`${params[0]}:${params[1]}`, params);
    }
    return { rows: [], rowCount: 0 };
  };
}

function fixture() {
  const row = (number: string, due: string) => ({
    "Order Number": number,
    "Store Number": "007",
    "Store Name": "Fixture store",
    "Food Total": due,
    Commission: "0.00",
    "Sales Tax": "0.00",
    "Payment Transaction Fee": "0.00",
    "Caterer Total Due": due,
    Location: "private-customer-location",
    "Street Address": "private-customer-address",
    Driver: "private-driver",
    "House Account ID": "private-account",
    unexpectedSecret: "private-future-field",
  });
  const orderRows = [row("ABC-123", "0.10"), row("DEF-456", "0.20")];
  const adRows = [
    {
      "Store Number": "007",
      "Transaction Date": "2026-09-01T00:00:00",
      "Charge Type": "Order Submission",
      Cost: "-0.01",
      Tax: "-0.00",
      Credit: "0.00",
      Total: "-0.01",
      "Order Count": "1",
    },
  ];
  return {
    manifest: {
      schemaVersion: 1,
      paymentId: "101",
      runId: "20260914T175054Z-fixture",
      fetchedAt: "2026-09-14T17:50:54.000000+00:00",
      finishedAt: "2026-09-14T17:50:57.000000+00:00",
      status: "complete",
      reconciliationStatus: "matched",
      expectedOrderCount: 2,
      savedOrderCount: 2,
    },
    payment: {
      id: "101",
      amount: 0.29,
      name: "Fixture store",
      recipientId: "900",
      sentOn: "2026-09-08",
      startDate: "2026-08-31",
      endDate: "2026-09-06",
    },
    workbook: {
      "Order Data": [
        ...orderRows,
        {
          "Order Number": "Total",
          "Food Total": "0.30",
          "Caterer Total Due": "0.30",
        },
      ],
      "Ad Spend Data": [
        ...adRows,
        {
          "Store Number": "Total",
          Cost: "-0.01",
          Tax: "0.00",
          Credit: "0.00",
          Total: "-0.01",
        },
      ],
    },
    reconciliation: {
      status: "matched",
      warnings: [] as string[],
      orderCount: 2,
      orderPayoutTotal: "0.30",
      advertisingTotal: "-0.01",
      paymentAmount: "0.29",
      difference: "0.00",
      sourceSheets: ["Order Data", "Ad Spend Data"],
    },
    orders: orderRows.map((financials, index) => ({
      schemaVersion: 1,
      paymentId: "101",
      paymentItemId: String(201 + index),
      amountPaid: financials["Caterer Total Due"],
      financials,
      order: {
        id: String(301 + index),
        uuid: `12345678-1234-5678-9012-12345678900${index}`,
        orderNumber: financials["Order Number"].replace("-", ""),
        caterer: { id: "900", storeNumber: "007" },
        orderCustomer: { email: "private-customer-email" },
        event: { address: "private-event-address" },
        catererCart: { foodLineItems: [{ name: "private-item-detail" }] },
      },
    })),
  };
}

async function saveFixture(
  t: TestContext,
  value: ReturnType<typeof fixture>,
): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "ezcater-financial-storage-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFixture(directory, value);
  return directory;
}

async function writeFixture(
  directory: string,
  value: ReturnType<typeof fixture>,
) {
  for (const [name, content] of Object.entries(value)) {
    const filename = name === "orders" ? "orders.ndjson" : `${name}.json`;
    const raw =
      name === "orders"
        ? value.orders.map((row) => JSON.stringify(row)).join("\n") +
          (value.orders.length ? "\n" : "")
        : JSON.stringify(content) + "\n";
    await writeFile(path.join(directory, filename), raw, { mode: 0o600 });
  }
}

async function archiveFixture(
  db: FakeDatabase,
  directory: string,
  id = SOURCE_SNAPSHOT_ID,
) {
  const files: Record<string, string> = {};
  for (const filename of [
    "manifest.json",
    "payment.json",
    "workbook.json",
    "orders.ndjson",
    "reconciliation.json",
  ])
    files[filename] = createHash("sha256")
      .update(await readFile(path.join(directory, filename)))
      .digest("hex");
  db.sourceArchives.set(id, {
    paymentId: "101",
    uploaded: true,
    manifestSha256: files["manifest.json"],
    files,
  });
}

test("dry run validates without connecting to or changing the financial database", async (t) => {
  const value = fixture();
  const dir = await saveFixture(t, value);
  const db = new FakeDatabase();
  const r = await importFinancialSnapshot(dir, {
    pool: db.pool,
    validateOnly: true,
  });
  assert.ok(r.orderCount > 0);
  assert.equal(db.connections, 0);
  assert.equal(db.paymentWrites, 0);
  assert.equal(db.queries.length, 0);
  value.reconciliation.status = "needs_review";
  await writeFixture(dir, value);
  await assert.rejects(
    importFinancialSnapshot(dir, { pool: db.pool, validateOnly: true }),
    /Invalid/,
  );
  assert.equal(db.connections, 0);
});
test("imports exact decimal amounts and financial-only cells with evidence hashes", async (t) => {
  const value = fixture();
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  assert.deepEqual(
    await importFinancialSnapshot(directory, { pool: db.pool }),
    {
      paymentId: "101",
      orderCount: 2,
      adSpendCount: 1,
      paymentAmount: "0.29",
    },
  );
  assert.equal(db.state.payments.size, 1);
  assert.equal(db.state.orders.size, 2);
  assert.equal(db.state.ads.size, 1);
  const saved = db.state.payments.get("101")!;
  assert.equal(saved[1], "0.29");
  assert.equal(saved[9], "0.30");
  assert.equal(saved[10], "-0.01");
  assert.equal(
    saved[12],
    createHash("sha256")
      .update(await readFile(path.join(directory, "manifest.json")))
      .digest("hex"),
  );
  assert.equal(Object.keys(JSON.parse(String(saved[13]))).length, 5);
  assert.equal(JSON.stringify(db.queries).includes("private-"), false);
  const first = db.state.orders.get("101:201")!;
  assert.equal(first[5], "007");
  assert.equal(first[6], "0.10");
  assert.equal(first[13], 1);
  assert.equal(first[14], 1);
  assert.equal(db.releases, 1);
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
});

test("a financial import links only a matching completed source archive", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await archiveFixture(db, directory);
  await importFinancialSnapshot(directory, {
    pool: db.pool,
    sourceSnapshotId: SOURCE_SNAPSHOT_ID,
  });
  assert.equal(db.state.payments.get("101")![17], SOURCE_SNAPSHOT_ID);
  assert.ok(
    db.queries.findIndex(({ sql }) =>
      sql.startsWith("SELECT id FROM public.ezcater_portal_source_snapshots"),
    ) <
      db.queries.findIndex(({ sql }) =>
        sql.startsWith("INSERT INTO public.ezcater_portal_payments"),
      ),
  );
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
});

test("attaching an archive to an exact import preserves financial rows and update timestamps", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  const previous = structuredClone(db.state);
  await archiveFixture(db, directory);
  const start = db.queries.length;
  await importFinancialSnapshot(directory, {
    pool: db.pool,
    sourceSnapshotId: SOURCE_SNAPSHOT_ID,
  });
  const expected = structuredClone(previous);
  expected.payments.get("101")![17] = SOURCE_SNAPSHOT_ID;
  assert.deepEqual(db.state, expected);
  assert.equal(db.paymentWrites, 1);
  assert.equal(
    db.queries.slice(start).some(({ sql }) => sql.startsWith("DELETE FROM")),
    false,
  );
  const attached = structuredClone(db.state);
  await importFinancialSnapshot(directory, {
    pool: db.pool,
    sourceSnapshotId: SOURCE_SNAPSHOT_ID,
  });
  assert.deepEqual(db.state, attached);
  // A later exact local-only reimport cannot erase an existing archive link.
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.deepEqual(db.state, attached);
});

for (const mismatch of [
  "missing",
  "payment",
  "pending",
  "manifest",
  "file",
] as const)
  test(`archive ${mismatch} mismatch blocks financial writes`, async (t) => {
    const directory = await saveFixture(t, fixture());
    const db = new FakeDatabase();
    await archiveFixture(db, directory);
    const archive = db.sourceArchives.get(SOURCE_SNAPSHOT_ID)!;
    if (mismatch === "missing") db.sourceArchives.clear();
    if (mismatch === "payment") archive.paymentId = "999";
    if (mismatch === "pending") archive.uploaded = false;
    if (mismatch === "manifest") archive.manifestSha256 = "bad";
    if (mismatch === "file") archive.files["orders.ndjson"] = "bad";
    await assert.rejects(
      importFinancialSnapshot(directory, {
        pool: db.pool,
        sourceSnapshotId: SOURCE_SNAPSHOT_ID,
      }),
      /source archive does not match/,
    );
    assert.equal(db.paymentWrites, 0);
    assert.equal(db.state.orders.size, 0);
    assert.equal(db.queries.at(-1)?.sql, "ROLLBACK");
  });

test("an invalid archive UUID is rejected before opening the financial database", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await assert.rejects(
    importFinancialSnapshot(directory, {
      pool: db.pool,
      sourceSnapshotId: "invalid",
    }),
    /source snapshot id is not a UUID/,
  );
  assert.equal(db.connections, 0);
});

test("archive-only maintenance attaches identical evidence without upserting financial data", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  await archiveFixture(db, directory);
  const previous = structuredClone(db.state);
  const start = db.queries.length;
  await importFinancialSnapshot(directory, {
    pool: db.pool,
    sourceSnapshotId: SOURCE_SNAPSHOT_ID,
    attachArchiveOnly: true,
  });
  const expected = structuredClone(previous);
  expected.payments.get("101")![17] = SOURCE_SNAPSHOT_ID;
  assert.deepEqual(db.state, expected);
  assert.equal(
    db.queries
      .slice(start)
      .some(({ sql }) => /^(INSERT INTO|DELETE FROM)/.test(sql)),
    false,
  );
  assert.equal(db.paymentWrites, 1);
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
});

for (const modifiedTimestamp of ["same", "newer"] as const)
  test(`archive-only maintenance rejects changed files with ${modifiedTimestamp} timestamp`, async (t) => {
    const value = fixture();
    const directory = await saveFixture(t, value);
    const db = new FakeDatabase();
    await importFinancialSnapshot(directory, { pool: db.pool });
    const previous = structuredClone(db.state);
    // Still financially valid, but it is not the evidence originally imported.
    value.payment.name = "Changed local payment";
    if (modifiedTimestamp === "newer")
      value.manifest.fetchedAt = "2026-09-14T17:50:55.000000+00:00";
    await writeFixture(directory, value);
    await archiveFixture(db, directory);
    const start = db.queries.length;
    await assert.rejects(
      importFinancialSnapshot(directory, {
        pool: db.pool,
        sourceSnapshotId: SOURCE_SNAPSHOT_ID,
        attachArchiveOnly: true,
      }),
      /archive attachment differs/,
    );
    assert.deepEqual(db.state, previous);
    assert.equal(
      db.queries
        .slice(start)
        .some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM)/.test(sql)),
      false,
    );
    assert.equal(db.queries.at(-1)?.sql, "ROLLBACK");
  });

test("archive-only maintenance rejects a concurrent fresh import after the source was prepared", async (t) => {
  const oldDirectory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await importFinancialSnapshot(oldDirectory, { pool: db.pool });
  await archiveFixture(db, oldDirectory);
  // The backfill has selected/read/uploaded oldDirectory when the worker commits
  // a fresh capture. Attachment must compare against that current locked row.
  const fresh = fixture();
  fresh.manifest.fetchedAt = "2026-09-14T17:50:55.000000+00:00";
  fresh.payment.name = "Fresh worker import";
  const freshDirectory = await saveFixture(t, fresh);
  await importFinancialSnapshot(freshDirectory, { pool: db.pool });
  const current = structuredClone(db.state);
  const start = db.queries.length;
  await assert.rejects(
    importFinancialSnapshot(oldDirectory, {
      pool: db.pool,
      sourceSnapshotId: SOURCE_SNAPSHOT_ID,
      attachArchiveOnly: true,
    }),
    /Stale ezCater financial snapshot/,
  );
  assert.deepEqual(db.state, current);
  assert.equal(
    db.queries
      .slice(start)
      .some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM)/.test(sql)),
    false,
  );
});

test("archive-only maintenance never inserts an absent payment", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await archiveFixture(db, directory);
  await assert.rejects(
    importFinancialSnapshot(directory, {
      pool: db.pool,
      sourceSnapshotId: SOURCE_SNAPSHOT_ID,
      attachArchiveOnly: true,
    }),
    /archive attachment differs/,
  );
  assert.equal(db.paymentWrites, 0);
  assert.equal(db.state.payments.size, 0);
});

test("re-import is idempotent and a replacement removes stale order and ad rows", async (t) => {
  const value = fixture();
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  const first = structuredClone(db.state);
  const beforeDuplicate = db.queries.length;
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.deepEqual(db.state, first);
  assert.equal(db.paymentWrites, 1);
  assert.equal(
    db.queries
      .slice(beforeDuplicate)
      .some(
        ({ sql }) =>
          sql.startsWith("DELETE FROM") ||
          sql.includes("INSERT INTO public.ezcater_portal_payment_orders") ||
          sql.includes("INSERT INTO public.ezcater_portal_payment_ad_spend"),
      ),
    false,
  );
  value.orders.pop();
  value.workbook["Order Data"] = [value.workbook["Order Data"][0]];
  value.workbook["Ad Spend Data"] = [];
  value.manifest.expectedOrderCount =
    value.manifest.savedOrderCount =
    value.reconciliation.orderCount =
      1;
  value.payment.amount = 0.1;
  Object.assign(value.reconciliation, {
    orderPayoutTotal: "0.10",
    advertisingTotal: "0.00",
    paymentAmount: "0.10",
  });
  await writeFixture(directory, value);
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(db.state.payments.size, 1);
  assert.equal(db.state.orders.size, 1);
  assert.equal(db.state.orders.has("101:202"), false);
  assert.equal(db.state.ads.size, 0);
});

test("a failed replacement rolls back the payment and its deleted children", async (t) => {
  const value = fixture();
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  const previous = structuredClone(db.state);
  value.manifest.fetchedAt = "2026-09-14T17:50:55.000000+00:00";
  await writeFixture(directory, value);
  db.failOrderInsert = true;
  await assert.rejects(
    importFinancialSnapshot(directory, { pool: db.pool }),
    /simulated insert failure/,
  );
  assert.deepEqual(db.state, previous);
  assert.equal(db.queries.at(-1)?.sql, "ROLLBACK");
  assert.equal(db.releases, 2);
});

test("resuming an older snapshot cannot replace a newer payment or its children", async (t) => {
  const oldValue = fixture();
  const oldDirectory = await saveFixture(t, oldValue);
  const newValue = fixture();
  newValue.manifest.fetchedAt = "2026-09-14T17:50:55.000000+00:00";
  newValue.manifest.runId = "20260914T175055Z-newfixture";
  newValue.payment.name = "Updated store";
  const newDirectory = await saveFixture(t, newValue);
  const db = new FakeDatabase();
  const newerArchiveId = "33333333-3333-4333-8333-333333333333";
  await archiveFixture(db, oldDirectory);
  await archiveFixture(db, newDirectory, newerArchiveId);
  await importFinancialSnapshot(newDirectory, {
    pool: db.pool,
    sourceSnapshotId: newerArchiveId,
  });
  const current = structuredClone(db.state);
  const beforeOld = db.queries.length;
  await assert.rejects(
    importFinancialSnapshot(oldDirectory, {
      pool: db.pool,
      sourceSnapshotId: SOURCE_SNAPSHOT_ID,
    }),
    {
      message: "Stale ezCater financial snapshot",
    },
  );
  assert.deepEqual(db.state, current);
  assert.equal(db.paymentWrites, 1);
  assert.equal(
    db.queries
      .slice(beforeOld)
      .some(({ sql }) => sql.startsWith("DELETE FROM")),
    false,
  );
  assert.equal(db.queries.at(-1)?.sql, "ROLLBACK");
  assert.equal(db.releases, 2);
  assert.match(
    db.queries.find(({ sql }) =>
      sql.startsWith("INSERT INTO public.ezcater_portal_payments"),
    )!.sql,
    /existing\.fetched_at <= EXCLUDED\.fetched_at/,
  );
  assert.equal(db.state.payments.get("101")![17], newerArchiveId);
});

const corruptions: [
  string,
  (value: ReturnType<typeof fixture>) => void,
  RegExp,
][] = [
  [
    "incomplete manifest",
    (v) => {
      v.manifest.status = "incomplete";
    },
    /complete, matched/,
  ],
  [
    "review manifest",
    (v) => {
      v.manifest.reconciliationStatus = "needs_review";
    },
    /complete, matched/,
  ],
  [
    "warnings hidden by matched status",
    (v) => {
      v.reconciliation.warnings = ["review"];
    },
    /warnings/,
  ],
  [
    "manifest payment mismatch",
    (v) => {
      v.manifest.paymentId = "999";
    },
    /manifest payment id/,
  ],
  [
    "record payment mismatch",
    (v) => {
      v.orders[0].paymentId = "999";
    },
    /payment id/,
  ],
  [
    "partial saved orders",
    (v) => {
      v.orders.pop();
    },
    /counts/,
  ],
  [
    "wrong expected count",
    (v) => {
      v.manifest.expectedOrderCount = 3;
    },
    /counts/,
  ],
  [
    "duplicate payment item",
    (v) => {
      v.orders[1].paymentItemId = v.orders[0].paymentItemId;
    },
    /uniquely/,
  ],
  [
    "duplicate order UUID",
    (v) => {
      v.orders[1].order.uuid = v.orders[0].order.uuid;
    },
    /uniquely/,
  ],
  [
    "duplicate workbook order",
    (v) => {
      v.workbook["Order Data"][1]["Order Number"] = "ABC123";
    },
    /repeated/,
  ],
  [
    "unmatched workbook order",
    (v) => {
      v.workbook["Order Data"][1]["Order Number"] = "OTHER";
    },
    /uniquely/,
  ],
  [
    "workbook financial mismatch",
    (v) => {
      v.orders[0].financials = {
        ...v.orders[0].financials,
        Commission: "-0.01",
      };
    },
    /financial row/,
  ],
  [
    "recipient mismatch",
    (v) => {
      v.orders[0].order.caterer.id = "999";
    },
    /recipient/,
  ],
  [
    "store mismatch",
    (v) => {
      v.orders[0].order.caterer.storeNumber = "008";
    },
    /store number/,
  ],
  [
    "order payout mismatch",
    (v) => {
      v.orders[0].amountPaid = "0.11";
    },
    /payout/,
  ],
  [
    "fractional cents",
    (v) => {
      v.orders[0].amountPaid = "0.101";
    },
    /exact cents/,
  ],
  [
    "nonfinite amount",
    (v) => {
      v.orders[0].amountPaid = "NaN";
    },
    /exact cents/,
  ],
  [
    "wrong order workbook summary",
    (v) => {
      v.workbook["Order Data"][2]["Caterer Total Due"] = "0.31";
    },
    /summary/,
  ],
  [
    "wrong ad workbook summary",
    (v) => {
      v.workbook["Ad Spend Data"][1].Total = "-0.02";
    },
    /summary/,
  ],
  [
    "wrong ad components",
    (v) => {
      v.workbook["Ad Spend Data"][0].Cost = "-0.02";
    },
    /components/,
  ],
  [
    "payment total mismatch despite matched status",
    (v) => {
      v.payment.amount = 0.28;
      v.reconciliation.paymentAmount = "0.28";
    },
    /independent financial sums/,
  ],
  [
    "reconciliation sum mismatch",
    (v) => {
      v.reconciliation.orderPayoutTotal = "0.31";
    },
    /independent financial sums/,
  ],
  [
    "invalid payment date",
    (v) => {
      v.payment.sentOn = "2026-02-30";
    },
    /calendar date/,
  ],
  [
    "unknown workbook sheet",
    (v) => {
      Object.assign(v.workbook, { Unknown: [{ Total: "999.00" }] });
    },
    /unexpected workbook sheets/,
  ],
];

for (const [label, corrupt, expected] of corruptions)
  test(`rejects ${label} before database access`, async (t) => {
    const value = fixture();
    corrupt(value);
    const directory = await saveFixture(t, value);
    const db = new FakeDatabase();
    await assert.rejects(
      importFinancialSnapshot(directory, { pool: db.pool }),
      expected,
    );
    assert.equal(db.connections, 0);
    assert.equal(db.queries.length, 0);
  });

test("accepts advertising-only payments with an empty orders artifact", async (t) => {
  const value = fixture();
  value.orders = [];
  value.workbook["Order Data"] = [];
  value.manifest.expectedOrderCount =
    value.manifest.savedOrderCount =
    value.reconciliation.orderCount =
      0;
  value.payment.amount = -0.01;
  Object.assign(value.reconciliation, {
    orderPayoutTotal: "0.00",
    paymentAmount: "-0.01",
  });
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  assert.deepEqual(
    await importFinancialSnapshot(directory, { pool: db.pool }),
    {
      paymentId: "101",
      orderCount: 0,
      adSpendCount: 1,
      paymentAmount: "-0.01",
    },
  );
});

test("supports early complete v1 snapshots without optional completion metadata", async (t) => {
  const value = fixture();
  Reflect.deleteProperty(value.manifest, "finishedAt");
  Reflect.deleteProperty(value.reconciliation, "sourceSheets");
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(db.state.payments.get("101")![16], null);
});

test("default database access is disabled outside staging", async (t) => {
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = "production";
  t.after(() => {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
  });
  const directory = await saveFixture(t, fixture());
  await assert.rejects(importFinancialSnapshot(directory), /staging-only/);
  await assert.rejects(listFinancialPayments(), /staging-only/);
  await assert.rejects(financialPaymentDetail("101"), /staging-only/);
});

test("read APIs parameterize inputs, bound limits, and consistently return a missing payment", async () => {
  const db = new FakeDatabase();
  await assert.rejects(listFinancialPayments(0, { pool: db.pool }), /limit/);
  await assert.rejects(listFinancialPayments(1001, { pool: db.pool }), /limit/);
  await assert.rejects(
    financialPaymentDetail("101 OR 1=1", { pool: db.pool }),
    /identifier/,
  );
  assert.deepEqual(await listFinancialPayments(25, { pool: db.pool }), []);
  assert.deepEqual(db.queries.at(-1)?.params, [25]);
  assert.equal(await financialPaymentDetail("101", { pool: db.pool }), null);
  assert.equal(
    db.queries.at(-3)?.sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  assert.deepEqual(db.queries.at(-2)?.params, ["101"]);
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
  assert.equal(db.releases, 1);
});

test("migration keeps exact numeric amounts, financial row keys and local evidence separate from brands", async () => {
  const migration = await readFile(
    path.resolve(
      __dirname,
      "../../migrations/0041_ezcater_portal_financials.sql",
    ),
    "utf8",
  );
  assert.match(migration, /payment_id TEXT PRIMARY KEY/);
  assert.match(migration, /PRIMARY KEY \(payment_id, payment_item_id\)/);
  assert.match(migration, /PRIMARY KEY \(payment_id, row_index\)/);
  assert.match(migration, /amount NUMERIC\(20, 2\)/);
  assert.match(migration, /manifest_sha256 TEXT NOT NULL/);
  assert.match(
    migration,
    /CHECK \(amount = order_payout_total \+ advertising_total\)/,
  );
  assert.doesNotMatch(migration, /brand_key|customer.*JSONB|order_payload/i);
});
