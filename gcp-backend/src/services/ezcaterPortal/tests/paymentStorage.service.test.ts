import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Pool } from "pg";
import { getPortalAccount } from "../config/accounts";
import { MissingFoodItemDetailsError } from "../financials/snapshotValidation.service";
import {
  financialPaymentDetail as financialPaymentDetailImpl,
  importFinancialSnapshot as importFinancialSnapshotImpl,
  listFinancialPayments as listFinancialPaymentsImpl,
} from "../financials/paymentStorage.service";

const importFinancialSnapshot = (
  directory: string,
  options: Partial<Parameters<typeof importFinancialSnapshotImpl>[1]> = {},
) =>
  importFinancialSnapshotImpl(directory, {
    accountKey: "rusty_taco",
    ...options,
  });
const listFinancialPayments = (
  limit = 100,
  options: Parameters<typeof listFinancialPaymentsImpl>[2] = {},
) => listFinancialPaymentsImpl("rusty_taco", limit, options);
const financialPaymentDetail = (
  paymentId: string,
  options: Parameters<typeof financialPaymentDetailImpl>[2] = {},
) => financialPaymentDetailImpl("rusty_taco", paymentId, options);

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
      accountKey: string;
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
        archive.accountKey === params[4] &&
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
      assert.match(sql, /account_key=\$3/);
      const existing = this.state.payments.get(`${params[2]}:${params[0]}`);
      assert.ok(existing);
      assert.equal(sql.includes("updated_at"), false);
      existing[17] = params[1];
      return { rows: [], rowCount: 1 };
    } else if (sql.startsWith("INSERT INTO public.ezcater_portal_payments")) {
      assert.match(sql, /ON CONFLICT \(account_key,payment_id\)/);
      const existing = this.state.payments.get(`${params[18]}:${params[0]}`);
      if (
        existing &&
        (Date.parse(String(existing[15])) > Date.parse(String(params[15])) ||
          (existing[12] === params[12] && existing[13] === params[13]))
      )
        return { rows: [], rowCount: 0 };
      this.state.payments.set(`${params[18]}:${params[0]}`, params);
      this.paymentWrites++;
      return { rows: [{ payment_id: params[0] }], rowCount: 1 };
    } else if (sql.startsWith("SELECT manifest_sha256=$2")) {
      assert.match(sql, /FOR UPDATE$/);
      assert.match(sql, /account_key=\$5/);
      const existing = this.state.payments.get(`${params[4]}:${params[0]}`);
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
      assert.match(sql, /account_key=\$5/);
      const existing = this.state.payments.get(`${params[4]}:${params[0]}`);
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
      assert.match(sql, /account_key=\$2/);
      const rows = sql.includes("payment_orders")
        ? this.state.orders
        : this.state.ads;
      for (const [key, values] of rows)
        if (values[0] === params[0] && values.at(-1) === params[1])
          rows.delete(key);
    } else if (
      sql.startsWith("INSERT INTO public.ezcater_portal_payment_orders")
    ) {
      if (this.failOrderInsert) throw new Error("simulated insert failure");
      this.state.orders.set(`${params[15]}:${params[0]}:${params[1]}`, params);
    } else if (
      sql.startsWith("INSERT INTO public.ezcater_portal_payment_ad_spend")
    ) {
      this.state.ads.set(`${params[11]}:${params[0]}:${params[1]}`, params);
    } else if (sql.startsWith("SELECT payment_id AS")) {
      assert.match(sql, /account_key=\$2/);
      const rows = sql.includes("FROM public.ezcater_portal_payment_orders")
        ? [...this.state.orders.values()]
            .filter((row) => row[0] === params[0] && row.at(-1) === params[1])
            .map((row) => ({
              accountKey: row.at(-1),
              paymentId: row[0],
              paymentItemId: row[1],
            }))
        : sql.includes("FROM public.ezcater_portal_payment_ad_spend")
          ? [...this.state.ads.values()]
              .filter((row) => row[0] === params[0] && row.at(-1) === params[1])
              .map((row) => ({
                accountKey: row.at(-1),
                paymentId: row[0],
                rowIndex: row[1],
              }))
          : [...this.state.payments.values()]
              .filter(
                (row) =>
                  row[18] === params[1] &&
                  (sql.includes("LIMIT") || row[0] === params[0]),
              )
              .map((row) => ({
                accountKey: row[18],
                paymentId: row[0],
                amount: row[1],
                fetchedAt: row[15],
                finishedAt: row[16],
                importedAt: row[15],
                updatedAt: row[15],
              }));
      return { rows, rowCount: rows.length };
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

const fixtureRoots = new WeakMap<TestContext, string>();
async function saveFixture(
  t: TestContext,
  value: ReturnType<typeof fixture>,
  accountKey?: string,
): Promise<string> {
  let root = fixtureRoots.get(t);
  if (!root) {
    root = await mkdtemp(path.join(tmpdir(), "ezcater-financial-storage-"));
    fixtureRoots.set(t, root);
    const previous = process.env.EZCATER_PORTAL_STATE_DIR;
    process.env.EZCATER_PORTAL_STATE_DIR = root;
    const temporaryRoot = root;
    t.after(async () => {
      if (previous === undefined) delete process.env.EZCATER_PORTAL_STATE_DIR;
      else process.env.EZCATER_PORTAL_STATE_DIR = previous;
      await rm(temporaryRoot, { recursive: true, force: true });
    });
  }
  const parent = path.join(
    root,
    ...(accountKey ? ["accounts", accountKey] : []),
    "payments",
    "101",
  );
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, "snapshot-"));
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
    accountKey: "rusty_taco",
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
      accountKey: "rusty_taco",
      paymentId: "101",
      orderCount: 2,
      adSpendCount: 1,
      paymentAmount: "0.29",
    },
  );
  assert.equal(db.state.payments.size, 1);
  assert.equal(db.state.orders.size, 2);
  assert.equal(db.state.ads.size, 1);
  const saved = db.state.payments.get("rusty_taco:101")!;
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
  const first = db.state.orders.get("rusty_taco:101:201")!;
  assert.equal(first[5], "7");
  assert.equal(first[6], "0.10");
  assert.equal(first[13], 1);
  assert.equal(first[14], 1);
  assert.equal(db.releases, 1);
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
});

test("imports numeric floating noise as exact cents while preserving raw evidence", async (t) => {
  const value = fixture();
  const noisyAmount = 1.759999999999998;
  Object.assign(value.orders[0], { amountPaid: noisyAmount });
  Object.assign(value.orders[0].financials, {
    "Food Total": noisyAmount,
    "Caterer Total Due": noisyAmount,
  });
  Object.assign(value.workbook["Order Data"][2], {
    "Food Total": "1.96",
    "Caterer Total Due": "1.96",
  });
  value.payment.amount = 1.95;
  value.reconciliation.orderPayoutTotal = "1.96";
  value.reconciliation.paymentAmount = "1.95";
  const directory = await saveFixture(t, value);
  const filenames = [
    "manifest.json",
    "payment.json",
    "workbook.json",
    "orders.ndjson",
    "reconciliation.json",
  ];
  const original = await Promise.all(
    filenames.map((filename) => readFile(path.join(directory, filename))),
  );
  const db = new FakeDatabase();
  const result = await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(result.paymentAmount, "1.95");
  const saved = db.state.orders.get("rusty_taco:101:201")!;
  assert.equal(saved[6], "1.76");
  assert.equal(saved[7], "1.76");
  assert.equal(saved[11], "1.76");
  const rawRow = JSON.parse(String(saved[12]));
  assert.equal(rawRow["Food Total"], noisyAmount);
  assert.equal(rawRow["Caterer Total Due"], noisyAmount);
  const hashes = JSON.parse(
    String(db.state.payments.get("rusty_taco:101")![13]),
  );
  for (const [index, filename] of filenames.entries()) {
    assert.deepEqual(
      await readFile(path.join(directory, filename)),
      original[index],
    );
    assert.equal(
      hashes[filename],
      createHash("sha256").update(original[index]).digest("hex"),
    );
  }
});

for (const [amount, expected] of [
  [0.100000001, "0.10"],
  [0.099999999, "0.10"],
  [-1.759999999999998, "-1.76"],
  [-0.100000001, "-0.10"],
  [1e-9, "0.00"],
  [-1e-9, "0.00"],
  [Number.MIN_VALUE, "0.00"],
  [90071992547409.9, "90071992547409.90"],
] as const)
  test(`accepts numeric ${amount} within cent tolerance and safe range`, async (t) => {
    const value = fixture();
    Object.assign(value.orders[0].financials, { Commission: amount });
    const directory = await saveFixture(t, value);
    const db = new FakeDatabase();
    await importFinancialSnapshot(directory, { pool: db.pool });
    assert.equal(db.state.orders.get("rusty_taco:101:201")![8], expected);
  });

for (const amount of [
  1.755,
  1.7600000011,
  0.10000000100000002,
  1e-8,
  "1.759999999999998",
  "0.000000001",
  "1e-9",
  90071992547410,
] as const)
  test(`rejects monetary ${JSON.stringify(amount)} (${typeof amount}) before database access`, async (t) => {
    const value = fixture();
    Object.assign(value.orders[0], { amountPaid: amount });
    const directory = await saveFixture(t, value);
    const db = new FakeDatabase();
    await assert.rejects(
      importFinancialSnapshot(directory, { pool: db.pool }),
      /exact cents|not an exact amount/,
    );
    assert.equal(db.connections, 0);
    assert.equal(db.queries.length, 0);
  });

test("rejects adjustment summary mismatch despite numeric noise and matched status", async (t) => {
  const value = fixture();
  Object.assign(value.orders[0], { amountPaid: 0.100000000000001 });
  Object.assign(value.orders[0].financials, { Adjustments: "0.10" });
  Object.assign(value.workbook["Order Data"][2], { Adjustments: "0.11" });
  assert.equal(value.manifest.reconciliationStatus, "matched");
  assert.equal(value.reconciliation.status, "matched");
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  await assert.rejects(
    importFinancialSnapshot(directory, { pool: db.pool }),
    /workbook summary does not match Adjustments/,
  );
  assert.equal(db.connections, 0);
  assert.equal(db.queries.length, 0);
});

test("imports lifetime earnings separately from the current adjusted payout", async (t) => {
  const value = fixture();
  Object.assign(value.orders[0], { amountPaid: 1.759999999999998 });
  value.orders[1].amountPaid = "20.19";
  Object.assign(value.orders[0].financials, {
    "Food Total": "21.95",
    "Caterer Total Due": "21.95",
  });
  Object.assign(value.orders[1].financials, {
    "Food Total": "20.19",
    "Caterer Total Due": "20.19",
  });
  Object.assign(value.workbook["Order Data"][2], {
    "Food Total": "42.14",
    "Caterer Total Due": "42.14",
  });
  value.workbook["Ad Spend Data"] = [];
  value.payment.amount = 21.95;
  Object.assign(value.reconciliation, {
    orderPayoutTotal: "21.95",
    advertisingTotal: "0.00",
    paymentAmount: "21.95",
  });
  assert.equal(value.manifest.reconciliationStatus, "matched");
  assert.equal(value.reconciliation.status, "matched");
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  const result = await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(result.orderCount, 2);
  const inserted = db.queries.filter((q) =>
    q.sql.startsWith("INSERT INTO public.ezcater_portal_payment_orders"),
  );
  assert.equal(inserted.length, 2);
  assert.equal(db.state.orders.get("rusty_taco:101:201")![6], "1.76");
  assert.equal(db.state.orders.get("rusty_taco:101:201")![11], "21.95");
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
});

test("legacy settlement-only review is importable without editing original evidence", async (t) => {
  const value = fixture();
  value.manifest.reconciliationStatus = "needs_review";
  value.reconciliation.status = "needs_review";
  value.reconciliation.warnings = [
    "Order payouts plus advertising do not equal the payment.",
  ];
  value.payment.amount = 0.1;
  value.reconciliation.paymentAmount = "0.10";
  value.reconciliation.difference = "0.19";
  const directory = await saveFixture(t, value);
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(db.state.orders.size, 2);
});

test("missing food-item detail blocks import with a count-only diagnostic", async (t) => {
  const value = fixture();
  Object.assign(value.manifest, {
    schemaVersion: 2,
    accountKey: "rusty_taco",
    portalAccountId: getPortalAccount("rusty_taco").expectedPortalAccountId,
    reconciliationStatus: "needs_review",
  });
  value.reconciliation.status = "needs_review";
  value.reconciliation.warnings = value.orders.map(
    (order) =>
      `Paid food has no returned line items for payment item ${order.paymentItemId}`,
  );
  for (const order of value.orders) order.order.catererCart.foodLineItems = [];
  const directory = await saveFixture(t, value, "rusty_taco");
  const db = new FakeDatabase();
  await assert.rejects(
    importFinancialSnapshot(directory, { pool: db.pool }),
    (error: unknown) => {
      assert.ok(error instanceof MissingFoodItemDetailsError);
      assert.equal(error.orderCount, 2);
      assert.equal(
        error.message,
        "Invalid ezCater financial snapshot: missing food-item details for 2 paid orders",
      );
      return true;
    },
  );
  assert.equal(db.connections, 0);
  assert.equal(db.paymentWrites, 0);
  assert.equal(db.queries.length, 0);
});

test("unknown, mixed and malformed review warnings keep the generic validation error", async (t) => {
  const known = "Paid food has no returned line items for payment item 201";
  const cases: unknown[] = [
    ["private-vendor-payload"],
    [known, "private-vendor-payload"],
    ["Paid food has no returned line items for payment item private-id"],
    [known + "\n"],
    [known, known],
    [null],
    { message: known },
  ];
  for (const warnings of cases) {
    const value = fixture();
    value.manifest.reconciliationStatus = "needs_review";
    Object.assign(value.reconciliation, { status: "needs_review", warnings });
    const directory = await saveFixture(t, value);
    const db = new FakeDatabase();
    await assert.rejects(
      importFinancialSnapshot(directory, { pool: db.pool }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(!(error instanceof MissingFoodItemDetailsError));
        assert.match(error.message, /^Invalid ezCater financial snapshot:/);
        assert.doesNotMatch(error.message, /private-/);
        return true;
      },
    );
    assert.equal(db.connections, 0);
  }
});

test("a financial import links only a matching completed source archive", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await archiveFixture(db, directory);
  await importFinancialSnapshot(directory, {
    pool: db.pool,
    sourceSnapshotId: SOURCE_SNAPSHOT_ID,
  });
  assert.equal(
    db.state.payments.get("rusty_taco:101")![17],
    SOURCE_SNAPSHOT_ID,
  );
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
  expected.payments.get("rusty_taco:101")![17] = SOURCE_SNAPSHOT_ID;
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
  expected.payments.get("rusty_taco:101")![17] = SOURCE_SNAPSHOT_ID;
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
  assert.equal(db.state.orders.has("rusty_taco:101:202"), false);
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
  assert.equal(db.state.payments.get("rusty_taco:101")![17], newerArchiveId);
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
    /independent financial sums/,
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
      accountKey: "rusty_taco",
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
  assert.equal(db.state.payments.get("rusty_taco:101")![16], null);
});

test("default database access requires feature opt-in", async (t) => {
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = "production";
  t.after(() => {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
  });
  const directory = await saveFixture(t, fixture());
  await assert.rejects(
    importFinancialSnapshot(directory),
    /feature is disabled/,
  );
  await assert.rejects(listFinancialPayments(), /feature is disabled/);
  await assert.rejects(financialPaymentDetail("101"), /feature is disabled/);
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
  assert.deepEqual(db.queries.at(-1)?.params, [25, "rusty_taco"]);
  assert.equal(await financialPaymentDetail("101", { pool: db.pool }), null);
  assert.equal(
    db.queries.at(-3)?.sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  assert.deepEqual(db.queries.at(-2)?.params, ["101", "rusty_taco"]);
  assert.equal(db.queries.at(-1)?.sql, "COMMIT");
  assert.equal(db.releases, 1);
});

test("migration keeps exact numeric amounts, financial row keys and local evidence separate from brands", async () => {
  const migration = await readFile(
    path.resolve(
      __dirname,
      "../../../migrations/0041_ezcater_portal_financials.sql",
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

function accountFixture(accountKey: string) {
  const value = fixture();
  Object.assign(value.manifest, {
    accountKey,
    schemaVersion: 2,
    portalAccountId: getPortalAccount(accountKey).expectedPortalAccountId,
  });
  for (const row of value.orders)
    Object.assign(row, { accountKey, schemaVersion: 2 });
  return value;
}

test("identical portal IDs coexist across accounts; reads, replacement and rollback preserve the other account", async (t) => {
  const db = new FakeDatabase();
  const rusty = accountFixture("rusty_taco");
  const dunn = accountFixture("dunn_brothers");
  const rustyDirectory = await saveFixture(t, rusty, "rusty_taco");
  const dunnDirectory = await saveFixture(t, dunn, "dunn_brothers");
  await importFinancialSnapshotImpl(rustyDirectory, {
    accountKey: "rusty_taco",
    pool: db.pool,
  });
  await importFinancialSnapshotImpl(dunnDirectory, {
    accountKey: "dunn_brothers",
    pool: db.pool,
  });
  assert.equal(db.state.payments.size, 2);
  assert.equal(db.state.orders.size, 4);
  assert.equal(db.state.ads.size, 2);
  const rustyState = structuredClone(
    [...db.state.payments, ...db.state.orders, ...db.state.ads].filter(
      ([key]) => key.startsWith("rusty_taco:"),
    ),
  );
  dunn.manifest.fetchedAt = "2026-09-15T17:50:54+00:00";
  dunn.manifest.finishedAt = "2026-09-15T17:50:57+00:00";
  await writeFixture(dunnDirectory, dunn);
  db.failOrderInsert = true;
  await assert.rejects(
    importFinancialSnapshotImpl(dunnDirectory, {
      accountKey: "dunn_brothers",
      pool: db.pool,
    }),
    /simulated/,
  );
  db.failOrderInsert = false;
  await importFinancialSnapshotImpl(dunnDirectory, {
    accountKey: "dunn_brothers",
    pool: db.pool,
  });
  assert.deepEqual(
    [...db.state.payments, ...db.state.orders, ...db.state.ads].filter(
      ([key]) => key.startsWith("rusty_taco:"),
    ),
    rustyState,
  );
  for (const accountKey of ["rusty_taco", "dunn_brothers"]) {
    const listed = await listFinancialPaymentsImpl(accountKey, 100, {
      pool: db.pool,
    });
    assert.deepEqual(
      listed.map((row) => row.accountKey),
      [accountKey],
    );
    const detail = await financialPaymentDetailImpl(accountKey, "101", {
      pool: db.pool,
    });
    assert.equal(detail?.payment.accountKey, accountKey);
    assert.equal(detail?.orders.length, 2);
    assert.ok(detail?.orders.every((row) => row.accountKey === accountKey));
    assert.ok(detail?.adSpend.every((row) => row.accountKey === accountKey));
  }
});

test("otherwise identical financial archive from another account cannot attach", async (t) => {
  const directory = await saveFixture(t, fixture());
  const db = new FakeDatabase();
  await importFinancialSnapshot(directory, { pool: db.pool });
  await archiveFixture(db, directory);
  db.sourceArchives.get(SOURCE_SNAPSHOT_ID)!.accountKey = "dunn_brothers";
  const before = structuredClone(db.state);
  await assert.rejects(
    importFinancialSnapshot(directory, {
      pool: db.pool,
      sourceSnapshotId: SOURCE_SNAPSHOT_ID,
      attachArchiveOnly: true,
    }),
    /source archive does not match/,
  );
  assert.deepEqual(db.state, before);
});

test("account path and manifest/order provenance are checked before database access", async (t) => {
  const value = accountFixture("dunn_brothers");
  const directory = await saveFixture(t, value, "dunn_brothers");
  const db = new FakeDatabase();
  await assert.rejects(
    importFinancialSnapshotImpl(directory, {
      accountKey: "rusty_taco",
      pool: db.pool,
    }),
    /outside the selected account/,
  );
  Reflect.set(value.manifest, "accountKey", "rusty_taco");
  await writeFixture(directory, value);
  await assert.rejects(
    importFinancialSnapshotImpl(directory, {
      accountKey: "dunn_brothers",
      pool: db.pool,
    }),
    /account provenance/,
  );
  Reflect.set(value.manifest, "accountKey", "dunn_brothers");
  Reflect.set(value.orders[0], "accountKey", "rusty_taco");
  await writeFixture(directory, value);
  await assert.rejects(
    importFinancialSnapshotImpl(directory, {
      accountKey: "dunn_brothers",
      pool: db.pool,
    }),
    /order schema/,
  );
  Reflect.deleteProperty(value.manifest, "accountKey");
  await writeFixture(directory, value);
  await assert.rejects(
    importFinancialSnapshotImpl(directory, {
      accountKey: "dunn_brothers",
      pool: db.pool,
    }),
    /account provenance/,
  );
  assert.equal(db.connections, 0);
});

test("schema v1 may be imported only from an explicit legacy Rusty payments directory", async (t) => {
  const value = fixture();
  const legacy = await saveFixture(t, value);
  await importFinancialSnapshot(legacy, { validateOnly: true });
  await assert.rejects(
    importFinancialSnapshotImpl(legacy, {
      accountKey: "dunn_brothers",
      validateOnly: true,
    }),
    /outside the selected account/,
  );
  const scoped = await saveFixture(t, value, "rusty_taco");
  await assert.rejects(
    importFinancialSnapshot(scoped, { validateOnly: true }),
    /legacy Rusty path/,
  );
});

test("schema v2 advertising-only evidence cannot omit provenance even on a legacy Rusty path", async (t) => {
  const value = fixture();
  value.manifest.schemaVersion = 2;
  value.orders = [];
  const directory = await saveFixture(t, value);
  await assert.rejects(
    importFinancialSnapshot(directory, { validateOnly: true }),
    /account provenance/,
  );
});

test("schema v2 financial imports reject absent, malformed or wrong-login portal account identity before database access", async (t) => {
  const value = accountFixture("dunn_brothers");
  const directory = await saveFixture(t, value, "dunn_brothers");
  const db = new FakeDatabase();
  for (const portalAccountId of [
    undefined,
    null,
    "",
    945312,
    "not-an-id",
    "943610",
  ]) {
    Reflect.set(value.manifest, "portalAccountId", portalAccountId);
    await writeFixture(directory, value);
    await assert.rejects(
      importFinancialSnapshotImpl(directory, {
        accountKey: "dunn_brothers",
        pool: db.pool,
      }),
      /portal account provenance/,
    );
  }
  assert.equal(db.connections, 0);
  Reflect.set(
    value.manifest,
    "portalAccountId",
    getPortalAccount("dunn_brothers").expectedPortalAccountId,
  );
  await writeFixture(directory, value);
  await importFinancialSnapshotImpl(directory, {
    accountKey: "dunn_brothers",
    pool: db.pool,
  });
  assert.equal(db.state.payments.size, 1);
});

test("account artifacts must be stored in the payments/payment/snapshot layout", async (t) => {
  const value = accountFixture("dunn_brothers");
  await saveFixture(t, value, "dunn_brothers");
  const misplaced = path.join(
    fixtureRoots.get(t)!,
    "accounts",
    "dunn_brothers",
    "auth",
    "101",
    "snapshot",
  );
  await mkdir(misplaced, { recursive: true });
  await writeFixture(misplaced, value);
  await assert.rejects(
    importFinancialSnapshotImpl(misplaced, {
      accountKey: "dunn_brothers",
      validateOnly: true,
    }),
    /outside the selected account/,
  );
  const wrongPayment = path.join(
    fixtureRoots.get(t)!,
    "accounts",
    "dunn_brothers",
    "payments",
    "102",
    "snapshot",
  );
  await mkdir(wrongPayment, { recursive: true });
  await writeFixture(wrongPayment, value);
  await assert.rejects(
    importFinancialSnapshotImpl(wrongPayment, {
      accountKey: "dunn_brothers",
      validateOnly: true,
    }),
    /directory payment id/,
  );
});

test("zero-padded workbook and order store numbers have the same financial identity", async (t) => {
  const value = fixture();
  value.orders.forEach((order) => {
    order.order.caterer.storeNumber = "7";
  });
  Reflect.set(value.orders[1].order.caterer, "storeNumber", 7);
  Reflect.set(value.workbook["Ad Spend Data"][0], "Store Number", 7);
  const db = new FakeDatabase();
  const directory = await saveFixture(t, value);
  await importFinancialSnapshot(directory, { pool: db.pool });
  assert.equal(db.state.orders.get("rusty_taco:101:201")![5], "7");
  assert.equal(db.state.ads.get("rusty_taco:101:1")![2], "7");
});

test("account migration preserves prior data and enforces composite account ownership", async () => {
  const sql = await readFile(
    path.join(
      __dirname,
      "../../../migrations/0045_ezcater_portal_accounts.sql",
    ),
    "utf8",
  );
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /settings ADD PRIMARY KEY \(account_key\)/);
  assert.match(sql, /VALUES \('dunn_brothers',false,false,'\{\}'\)/);
  for (const table of [
    "settings",
    "runs",
    "alerts",
    "payments",
    "payment_orders",
    "payment_ad_spend",
    "run_payments",
    "source_snapshots",
  ]) {
    assert.match(
      sql,
      new RegExp(
        `ezcater_portal_${table} ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco'`,
      ),
    );
    assert.match(
      sql,
      new RegExp(
        `ezcater_portal_${table} ALTER COLUMN account_key DROP DEFAULT`,
      ),
    );
  }
  assert.match(sql, /PRIMARY KEY\(account_key,payment_id\)/);
  assert.match(sql, /UNIQUE\(account_key,payment_id,snapshot_id\)/);
  assert.match(sql, /UNIQUE\(account_key,schedule_slot\)/);
  assert.match(sql, /UNIQUE\(account_key,dedupe_key\)/);
  assert.match(
    sql,
    /DROP CONSTRAINT ezcater_portal_source_snapshots_brand_key_check/,
  );
  assert.match(sql, /CHECK \(brand_key ~ '\^\[a-z\]\[a-z0-9_\]\{0,63\}\$'\)/);
  assert.equal(
    (sql.match(/FOREIGN KEY\(account_key,run_id\)/g) || []).length,
    2,
  );
  assert.equal(
    (
      sql.match(/FOREIGN KEY\(account_key,payment_id,source_snapshot_id\)/g) ||
      []
    ).length,
    2,
  );
  assert.doesNotMatch(
    sql,
    /ALTER TABLE public\.ezcater_portal_worker|DELETE FROM|TRUNCATE|UPDATE .*s3_|account_key IN\s*\(/,
  );
  assert.doesNotMatch(
    sql,
    /ALTER TABLE public\.ezcater_portal_source_snapshots[^;]*REFERENCES public\.ezcater_portal_payments/,
  );
  assert.ok(
    sql.indexOf(
      "DROP CONSTRAINT ezcater_portal_payment_orders_payment_id_fkey",
    ) < sql.indexOf("DROP CONSTRAINT ezcater_portal_payments_pkey"),
  );
});
