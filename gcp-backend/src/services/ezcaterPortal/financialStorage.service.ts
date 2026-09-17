import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Pool } from "pg";
import {
  accountStorage,
  getPortalAccount,
  legacyStorageRoot,
} from "./accounts";
import { normalizeStoreNumber } from "./recipientMappings";

type JsonObject = Record<string, unknown>;
/** Source cell values, with customer/address/account columns excluded. */
export type FinancialRow = Record<string, string | number | null>;
type StorageOptions = {
  accountKey: string;
  pool?: Pool;
  validateOnly?: boolean;
  sourceSnapshotId?: string;
  /** Attach an archive only if the currently imported evidence still matches. */
  attachArchiveOnly?: boolean;
};

/** Monetary values are fixed two-place decimal strings, never JS money floats. */
export type FinancialImportResult = {
  accountKey: string;
  paymentId: string;
  orderCount: number;
  adSpendCount: number;
  paymentAmount: string;
};

/** Dates are ISO calendar dates; timestamps are returned as ISO strings. */
export type FinancialPayment = {
  accountKey: string;
  paymentId: string;
  amount: string;
  sentOn: string;
  startDate: string;
  endDate: string;
  name: string;
  recipientId: string;
  orderCount: number;
  adSpendCount: number;
  orderPayoutTotal: string;
  advertisingTotal: string;
  snapshotPath: string;
  manifestSha256: string;
  sourceFilesSha256: Record<string, string>;
  sourceSnapshotId: string | null;
  runId: string;
  fetchedAt: string;
  finishedAt: string | null;
  importedAt: string;
  updatedAt: string;
};

/** References a local orders.ndjson line and the 1-based workbook data-row index. */
export type FinancialPaymentOrder = {
  accountKey: string;
  paymentId: string;
  paymentItemId: string;
  orderId: string;
  orderUuid: string;
  orderNumber: string;
  storeNumber: string | null;
  amountPaid: string;
  foodTotal: string;
  commission: string;
  salesTax: string;
  paymentTransactionFee: string;
  catererTotalDue: string;
  rawFinancialRow: FinancialRow;
  sourceOrderLine: number;
  sourceWorkbookRow: number;
};

/** transactionDate is the source-local wall time, without an invented timezone. */
export type FinancialPaymentAdSpend = {
  accountKey: string;
  paymentId: string;
  rowIndex: number;
  storeNumber: string | null;
  transactionDate: string | null;
  chargeType: string;
  cost: string;
  tax: string;
  credit: string;
  total: string;
  orderCount: number | null;
  rawFinancialRow: FinancialRow;
};

/** A consistent financial-only view of one imported snapshot. */
export type FinancialPaymentDetail = {
  payment: FinancialPayment;
  orders: FinancialPaymentOrder[];
  adSpend: FinancialPaymentAdSpend[];
};

const ORDER_MONEY_FIELDS = [
  "Food Total",
  "Promotion",
  "Delivery Fee",
  "External Integration Fee",
  "Commission",
  "Sales Tax",
  "Sales Tax Remitted by ezCater",
  "Tip",
  "Payment Transaction Fee",
  "Adjustments",
  "Discounts",
  "Misc Fees",
  "Preferred Partner Program",
  "Rewards",
  "Caterer Total Due",
  "Marketplace Fees Tax",
] as const;
const AD_MONEY_FIELDS = ["Cost", "Tax", "Credit", "Total"] as const;
const ORDER_SAFE_FIELDS = [
  "Order Number",
  "Store Number",
  "Store Name",
  "Caterer Name",
  "Event Date",
  "Submitted At",
  ...ORDER_MONEY_FIELDS,
  "Status",
  "Order Paid By Caterer Payment Method",
  "Source",
  "Promotion Code",
  "Campaign Name",
];
const AD_SAFE_FIELDS = [
  "Store Number",
  "Store Name",
  "Caterer Name",
  "Transaction Date",
  "Charge Type",
  ...AD_MONEY_FIELDS,
  "Order Count",
  "Campaign Name",
];
const MAX_CENTS = 99_999_999_999_999_999_999n; // NUMERIC(20,2)

function invalid(message: string): never {
  throw new Error(`Invalid ezCater financial snapshot: ${message}`);
}

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(`${label} must be an object`);
  return value as JsonObject;
}

function text(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 4096 ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    invalid(`${label} must be nonempty text`);
  return value;
}

function optionalStoreNumber(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0)
      invalid(`${label} must be an exact store identifier`);
    return normalizeStoreNumber(value);
  }
  return normalizeStoreNumber(text(value, label));
}

function identifier(value: unknown, label: string): string {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    invalid(`${label} is not an exact identifier`);
  const result = String(value);
  if (!/^[0-9]{1,20}$/.test(result))
    invalid(`${label} is not a portal identifier`);
  return result;
}

function count(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 2_147_483_647
  )
    invalid(`${label} must be a nonnegative integer`);
  return value;
}

function cents(value: unknown, label: string): bigint {
  if (typeof value !== "string" && typeof value !== "number")
    invalid(`${label} is missing an amount`);
  if (
    typeof value === "number" &&
    (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER / 100)
  )
    invalid(`${label} is not an exact amount`);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
  if (!match || (typeof value === "string" && match[4] !== undefined))
    invalid(`${label} must have exact cents`);
  const fraction = match[3] ?? "";
  const scale = fraction.length - Number(match[4] ?? 0);
  const coefficient = BigInt(match[2] + fraction);
  let magnitude: bigint;
  if (scale <= 2) {
    magnitude = coefficient * 10n ** BigInt(2 - scale);
  } else {
    const divisor = 10n ** BigInt(scale - 2);
    const remainder = coefficient % divisor;
    magnitude = coefficient / divisor;
    if (remainder !== 0n) {
      const distance =
        remainder * 2n <= divisor ? remainder : divisor - remainder;
      // JSON numbers may carry <= $1e-9 of floating-point noise. Compare
      // decimal integers so multiplying a large JS number by 100 cannot
      // lose a cent. Text amounts remain strict, including exponent syntax.
      if (typeof value !== "number" || distance * 10_000_000n > divisor)
        invalid(`${label} must have exact cents`);
      if (remainder * 2n > divisor) magnitude += 1n;
    }
  }
  if (typeof value === "number" && magnitude > BigInt(Number.MAX_SAFE_INTEGER))
    invalid(`${label} is not an exact amount`);
  if (magnitude > MAX_CENTS)
    invalid(`${label} exceeds the database amount range`);
  return match[1] ? -magnitude : magnitude;
}

function decimal(value: bigint): string {
  const magnitude = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

function money(value: unknown, label: string): string {
  return decimal(cents(value, label));
}

function date(value: unknown, label: string): string {
  const result = text(value, label);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString().slice(0, 10) !== result
  )
    invalid(`${label} is not a calendar date`);
  return result;
}

function timestamp(value: unknown, label: string): string {
  const result = text(value, label);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      result,
    ) ||
    !Number.isFinite(Date.parse(result))
  )
    invalid(`${label} is not a timestamp`);
  date(result.slice(0, 10), label);
  return result;
}

function localTimestamp(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  const result = text(value, label);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(result))
    invalid(`${label} is not a source-local timestamp`);
  timestamp(`${result}Z`, label);
  return result;
}

function orderKey(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function safeFinancialRow(
  row: JsonObject,
  fields: readonly string[],
): FinancialRow {
  const output: FinancialRow = {};
  for (const field of fields) {
    if (!(field in row)) continue;
    const value = row[field];
    if (
      value !== null &&
      typeof value !== "string" &&
      typeof value !== "number"
    )
      invalid("financial cells must be scalar values");
    output[field] = value;
  }
  return output;
}

function sheet(workbook: JsonObject, name: string): JsonObject[] {
  if (!(name in workbook)) return [];
  if (!Array.isArray(workbook[name])) invalid(`${name} must contain rows`);
  return workbook[name].map((row) => object(row, `${name} row`));
}

function verifySummary(
  rows: JsonObject[],
  summary: JsonObject | undefined,
  fields: readonly string[],
): void {
  for (const field of fields) {
    const present = rows.filter(
      (row) =>
        row[field] !== null && row[field] !== undefined && row[field] !== "",
    );
    const sum = present.reduce(
      (total, row) => total + cents(row[field], field),
      0n,
    );
    if (
      summary?.[field] !== null &&
      summary?.[field] !== undefined &&
      summary?.[field] !== "" &&
      cents(summary[field], `summary ${field}`) !== sum
    )
      invalid(`workbook summary does not match ${field}`);
  }
}

async function storagePool(
  options: Pick<StorageOptions, "pool">,
): Promise<Pool> {
  if (options.pool) return options.pool;
  if (process.env.APP_ENV !== "staging")
    throw new Error("ezCater portal financial storage is staging-only");
  return (await import("../../config/db")).pool;
}

/** Resolve actual paths, including the two explicitly supported Rusty layouts. */
export async function snapshotAccountPath(
  directory: string,
  accountKey: string,
) {
  getPortalAccount(accountKey);
  const resolved = await realpath(directory);
  const root = await realpath(accountStorage(accountKey)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (
    root &&
    /^payments\/[0-9]{1,20}\/[^/]+$/.test(path.relative(root, resolved))
  )
    return { directory: resolved, legacy: false };
  if (accountKey === "rusty_taco") {
    const legacyRoot = await realpath(legacyStorageRoot());
    const relative = path.relative(legacyRoot, resolved);
    if (/^(?:admin-[0-9]+\/)?payments\/[0-9]{1,20}\/[^/]+$/.test(relative))
      return { directory: resolved, legacy: true };
  }
  throw new Error(
    "Source snapshot is outside the selected account's private artifact directory.",
  );
}

export function assertSnapshotAccount(
  manifest: JsonObject,
  accountKey: string,
  legacy: boolean,
) {
  const account = getPortalAccount(accountKey);
  if (manifest.schemaVersion === 1 && (!legacy || accountKey !== "rusty_taco"))
    invalid("schema v1 source provenance requires a legacy Rusty path");
  if (
    manifest.accountKey !== accountKey &&
    !(
      manifest.accountKey === undefined &&
      manifest.schemaVersion === 1 &&
      accountKey === "rusty_taco" &&
      legacy
    )
  )
    invalid("source account provenance does not match the selected account");
  if (manifest.schemaVersion === 2) {
    if (
      typeof manifest.portalAccountId !== "string" ||
      !/^[0-9]{1,20}$/.test(manifest.portalAccountId)
    )
      invalid(
        "source portal account provenance requires a valid portal account id",
      );
    if (
      account.expectedPortalAccountId &&
      manifest.portalAccountId !== account.expectedPortalAccountId
    )
      invalid(
        "source portal account provenance does not match the selected account",
      );
  } else if (manifest.schemaVersion !== 1) {
    invalid("source account provenance requires a supported snapshot schema");
  }
}

/**
 * Validate every saved order, workbook mapping, summary, and decimal payout sum
 * before connecting. Atomically replace one payment's current financial snapshot.
 * Identical evidence hashes preserve financial fields, children and timestamps;
 * an uploaded source archive may be linked without rewriting financial evidence.
 * An older fetchedAt throws "Stale ezCater financial snapshot" without replacing
 * newer evidence; comparison and replacement share the payment's database lock.
 * Original workbook/order/customer/item evidence is never inserted into Postgres.
 */
export async function importFinancialSnapshot(
  directory: string,
  options: StorageOptions,
): Promise<FinancialImportResult> {
  const accountKey = getPortalAccount(options.accountKey).key;
  const location = await snapshotAccountPath(directory, accountKey);
  const snapshotPath = location.directory;
  const names = [
    "manifest.json",
    "payment.json",
    "workbook.json",
    "orders.ndjson",
    "reconciliation.json",
  ] as const;
  const buffers = await Promise.all(
    names.map((name) => readFile(path.join(snapshotPath, name))),
  );
  const sourceFilesSha256 = Object.fromEntries(
    names.map((name, index) => [
      name,
      createHash("sha256").update(buffers[index]).digest("hex"),
    ]),
  );
  const parse = (index: number): JsonObject => {
    try {
      return object(JSON.parse(buffers[index].toString("utf8")), names[index]);
    } catch {
      return invalid(`${names[index]} is not a JSON object`);
    }
  };
  const manifest = parse(0),
    payment = parse(1),
    workbook = parse(2),
    reconciliation = parse(4);
  assertSnapshotAccount(manifest, accountKey, location.legacy);
  // Older captures blocked on cash settlement differences. Accept only those
  // known warnings; every order/workbook identity and amount is revalidated below.
  const settlementOnly =
    Array.isArray(reconciliation.warnings) &&
    reconciliation.warnings.length > 0 &&
    reconciliation.warnings.every(
      (w) =>
        typeof w === "string" &&
        (/^Workbook and payment amount differ for payment item \d+$/.test(w) ||
          w === "Order payouts plus advertising do not equal the payment."),
    );
  if (
    (manifest.schemaVersion !== 2 &&
      !(manifest.schemaVersion === 1 && location.legacy)) ||
    manifest.status !== "complete" ||
    (manifest.reconciliationStatus !== "matched" &&
      !(settlementOnly && manifest.reconciliationStatus === "needs_review")) ||
    (reconciliation.status !== "matched" &&
      !(settlementOnly && reconciliation.status === "needs_review"))
  )
    invalid(
      "only complete, matched account-scoped snapshots or legacy Rusty schema v1 snapshots can be imported",
    );
  if (
    !Array.isArray(reconciliation.warnings) ||
    (reconciliation.warnings.length && !settlementOnly)
  )
    invalid("reconciliation contains warnings");
  const paymentId = identifier(payment.id, "payment id");
  if (path.basename(path.dirname(snapshotPath)) !== paymentId)
    invalid("snapshot directory payment id does not match payment");
  if (identifier(manifest.paymentId, "manifest payment id") !== paymentId)
    invalid("manifest payment id does not match payment");
  const recipientId = identifier(payment.recipientId, "recipient id");
  const runId = text(manifest.runId, "run id");
  const fetchedAt = timestamp(manifest.fetchedAt, "fetched at");
  // Early schema-v1 snapshots recorded completion status but no finish time.
  const finishedAt =
    manifest.finishedAt === undefined || manifest.finishedAt === null
      ? null
      : timestamp(manifest.finishedAt, "finished at");
  if (finishedAt !== null && Date.parse(finishedAt) < Date.parse(fetchedAt))
    invalid("snapshot finished before it started");
  const sentOn = date(payment.sentOn, "sent on"),
    startDate = date(payment.startDate, "start date"),
    endDate = date(payment.endDate, "end date");
  if (startDate > endDate) invalid("payment date range is reversed");
  const name = text(payment.name, "payment name");
  if (
    !Object.keys(workbook).length ||
    Object.keys(workbook).some(
      (name) => name !== "Order Data" && name !== "Ad Spend Data",
    )
  )
    invalid("unexpected workbook sheets");
  if (
    reconciliation.sourceSheets !== undefined &&
    (!Array.isArray(reconciliation.sourceSheets) ||
      !isDeepStrictEqual(
        [...reconciliation.sourceSheets].sort(),
        Object.keys(workbook).sort(),
      ))
  )
    invalid("reconciliation workbook sheets do not match");
  const orderRows = sheet(workbook, "Order Data");
  const orderSummaries = orderRows.filter(
    (row) => orderKey(row["Order Number"]) === "TOTAL",
  );
  if (orderSummaries.length > 1) invalid("repeated workbook order summary");
  const byNumber = new Map<string, { row: JsonObject; index: number }>();
  orderRows.forEach((row, index) => {
    const key = orderKey(row["Order Number"]);
    if (key === "TOTAL") return;
    if (!key || byNumber.has(key))
      invalid("workbook order numbers are missing or repeated");
    byNumber.set(key, { row, index: index + 1 });
  });
  verifySummary(
    [...byNumber.values()].map(({ row }) => row),
    orderSummaries[0],
    ORDER_MONEY_FIELDS,
  );
  const lines = buffers[3].toString("utf8").split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  if (
    count(manifest.expectedOrderCount, "expected order count") !==
      lines.length ||
    count(manifest.savedOrderCount, "saved order count") !== lines.length ||
    count(reconciliation.orderCount, "reconciliation order count") !==
      lines.length ||
    byNumber.size !== lines.length
  )
    invalid("saved order counts do not match");
  const itemIds = new Set<string>(),
    orderIds = new Set<string>(),
    orderUuids = new Set<string>(),
    orderNumbers = new Set<string>();
  const orders: FinancialPaymentOrder[] = lines.map((line, index) => {
    let record: JsonObject;
    try {
      record = object(JSON.parse(line), "saved order");
    } catch {
      return invalid("orders.ndjson contains an invalid record");
    }
    if (
      record.schemaVersion !== manifest.schemaVersion ||
      (manifest.schemaVersion === 2 && record.accountKey !== accountKey) ||
      (record.accountKey !== undefined && record.accountKey !== accountKey) ||
      identifier(record.paymentId, "order payment id") !== paymentId
    )
      invalid("order schema or payment id does not match");
    const paymentItemId = identifier(record.paymentItemId, "payment item id");
    const order = object(record.order, "order");
    const orderId = identifier(order.id, "order id");
    const orderUuid = text(order.uuid, "order UUID").toLowerCase();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        orderUuid,
      )
    )
      invalid("order UUID is invalid");
    const orderNumber = orderKey(text(order.orderNumber, "order number"));
    const matched = byNumber.get(orderNumber);
    if (
      !matched ||
      itemIds.has(paymentItemId) ||
      orderIds.has(orderId) ||
      orderUuids.has(orderUuid) ||
      orderNumbers.has(orderNumber)
    )
      invalid("payment orders do not match workbook rows uniquely");
    itemIds.add(paymentItemId);
    orderIds.add(orderId);
    orderUuids.add(orderUuid);
    orderNumbers.add(orderNumber);
    const row = object(record.financials, "order financials");
    if (!isDeepStrictEqual(row, matched.row))
      invalid("saved financial row does not match workbook");
    const caterer = object(order.caterer, "order caterer");
    if (identifier(caterer.id, "caterer id") !== recipientId)
      invalid("order recipient does not match payment");
    const storeNumber = optionalStoreNumber(
      row["Store Number"],
      "store number",
    );
    if (
      optionalStoreNumber(caterer.storeNumber, "order store number") !==
      storeNumber
    )
      invalid("order store number does not match workbook");
    const amountPaid = money(record.amountPaid, "amount paid");
    const catererTotalDue = money(
      row["Caterer Total Due"],
      "caterer total due",
    );
    // Cash allocated to this payment is not the order's lifetime net earnings.
    // Retain both independently; never subtract earlier payouts from earnings.
    return {
      accountKey,
      paymentId,
      paymentItemId,
      orderId,
      orderUuid,
      orderNumber,
      storeNumber,
      amountPaid,
      foodTotal: money(row["Food Total"], "food total"),
      commission: money(row.Commission, "commission"),
      salesTax: money(row["Sales Tax"], "sales tax"),
      paymentTransactionFee: money(
        row["Payment Transaction Fee"],
        "transaction fee",
      ),
      catererTotalDue,
      rawFinancialRow: safeFinancialRow(row, ORDER_SAFE_FIELDS),
      sourceOrderLine: index + 1,
      sourceWorkbookRow: matched.index,
    };
  });
  const adRows = sheet(workbook, "Ad Spend Data");
  const adSummaries = adRows.filter(
    (row) =>
      String(row["Store Number"] ?? "")
        .trim()
        .toUpperCase() === "TOTAL",
  );
  if (adSummaries.length > 1) invalid("repeated workbook advertising summary");
  const adSpend: FinancialPaymentAdSpend[] = [];
  adRows.forEach((row, index) => {
    if (
      String(row["Store Number"] ?? "")
        .trim()
        .toUpperCase() === "TOTAL"
    )
      return;
    const cost = cents(row.Cost, "advertising cost"),
      tax = cents(row.Tax, "advertising tax"),
      credit = cents(row.Credit, "advertising credit"),
      total = cents(row.Total, "advertising total");
    if (cost + tax + credit !== total)
      invalid("advertising components do not match total");
    const rawOrderCount = row["Order Count"];
    if (
      rawOrderCount !== null &&
      rawOrderCount !== undefined &&
      rawOrderCount !== "" &&
      !/^\d+$/.test(String(rawOrderCount))
    )
      invalid("advertising order count is invalid");
    adSpend.push({
      accountKey,
      paymentId,
      rowIndex: index + 1,
      storeNumber: optionalStoreNumber(
        row["Store Number"],
        "advertising store number",
      ),
      transactionDate: localTimestamp(
        row["Transaction Date"],
        "advertising transaction date",
      ),
      chargeType: text(row["Charge Type"], "advertising charge type"),
      cost: decimal(cost),
      tax: decimal(tax),
      credit: decimal(credit),
      total: decimal(total),
      orderCount:
        rawOrderCount === null ||
        rawOrderCount === undefined ||
        rawOrderCount === ""
          ? null
          : count(Number(rawOrderCount), "advertising order count"),
      rawFinancialRow: safeFinancialRow(row, AD_SAFE_FIELDS),
    });
  });
  verifySummary(
    adSpend.map((row) => row.rawFinancialRow),
    adSummaries[0],
    AD_MONEY_FIELDS,
  );
  const orderTotal = orders.reduce(
    (sum, row) => sum + cents(row.amountPaid, "order amount"),
    0n,
  );
  const adTotal = adSpend.reduce(
    (sum, row) => sum + cents(row.total, "advertising amount"),
    0n,
  );
  const paymentAmount = cents(payment.amount, "payment amount");
  if (
    cents(reconciliation.orderPayoutTotal, "reconciled order total") !==
      orderTotal ||
    cents(reconciliation.advertisingTotal, "reconciled advertising total") !==
      adTotal ||
    cents(reconciliation.paymentAmount, "reconciled payment amount") !==
      paymentAmount ||
    cents(reconciliation.difference, "reconciled difference") !==
      orderTotal + adTotal - paymentAmount
  )
    invalid(
      "independent financial sums do not match payment and reconciliation",
    );

  const result: FinancialImportResult = {
    accountKey,
    paymentId,
    orderCount: orders.length,
    adSpendCount: adSpend.length,
    paymentAmount: decimal(paymentAmount),
  };
  if (options.validateOnly) return result;
  if (options.attachArchiveOnly && !options.sourceSnapshotId)
    invalid("archive attachment requires a source snapshot id");
  if (
    options.sourceSnapshotId !== undefined &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      options.sourceSnapshotId,
    )
  )
    invalid("source snapshot id is not a UUID");
  const db = await storagePool(options);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (options.sourceSnapshotId) {
      const archive = await client.query(
        `SELECT id FROM public.ezcater_portal_source_snapshots
        WHERE id=$1 AND payment_id=$2 AND account_key=$5 AND upload_status='uploaded' AND manifest_sha256=$3
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_each_text($4::jsonb) AS evidence(filename, sha256)
            WHERE NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(files) AS artifact
              WHERE artifact->>'filename'=evidence.filename AND artifact->>'sha256'=evidence.sha256
            )
          )
        FOR SHARE`,
        [
          options.sourceSnapshotId,
          paymentId,
          sourceFilesSha256["manifest.json"],
          JSON.stringify(sourceFilesSha256),
          accountKey,
        ],
      );
      if (!archive.rowCount)
        invalid("source archive does not match the uploaded payment evidence");
    }
    if (options.attachArchiveOnly) {
      // The CLI's pre-upload check is only an early guard: a fresh worker import
      // may commit while S3 is uploading. Check the current row under lock and
      // never upsert or replace financial children in archive maintenance mode.
      const current = await client.query<{
        identical: boolean;
        newer: boolean;
      }>(
        `SELECT manifest_sha256=$2 AND source_files_sha256=$3::jsonb AS identical,
          fetched_at>$4::timestamptz AS newer
          FROM public.ezcater_portal_payments WHERE payment_id=$1 AND account_key=$5 FOR UPDATE`,
        [
          paymentId,
          sourceFilesSha256["manifest.json"],
          JSON.stringify(sourceFilesSha256),
          fetchedAt,
          accountKey,
        ],
      );
      if (current.rows[0]?.newer)
        throw new Error("Stale ezCater financial snapshot");
      if (!current.rows[0]?.identical)
        invalid(
          "archive attachment differs from the currently imported evidence",
        );
      await client.query(
        `UPDATE public.ezcater_portal_payments SET source_snapshot_id=$2
        WHERE payment_id=$1 AND account_key=$3 AND source_snapshot_id IS DISTINCT FROM $2::uuid`,
        [paymentId, options.sourceSnapshotId, accountKey],
      );
      await client.query("COMMIT");
      return result;
    }
    // PostgreSQL also locks the conflicting row when the WHERE rejects its
    // update. This keeps the following stale/identical check and child replacement
    // serialized with concurrent imports, including microsecond timestamp values.
    const upsert = await client.query(
      `INSERT INTO public.ezcater_portal_payments AS existing
      (payment_id, amount, sent_on, start_date, end_date, name, recipient_id,
       order_count, ad_spend_count, order_payout_total, advertising_total,
       snapshot_path, manifest_sha256, source_files_sha256, run_id, fetched_at, finished_at, source_snapshot_id, account_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
      ON CONFLICT (account_key,payment_id) DO UPDATE SET
       amount=EXCLUDED.amount, sent_on=EXCLUDED.sent_on, start_date=EXCLUDED.start_date,
       end_date=EXCLUDED.end_date, name=EXCLUDED.name, recipient_id=EXCLUDED.recipient_id,
       order_count=EXCLUDED.order_count, ad_spend_count=EXCLUDED.ad_spend_count,
       order_payout_total=EXCLUDED.order_payout_total, advertising_total=EXCLUDED.advertising_total,
       snapshot_path=EXCLUDED.snapshot_path, manifest_sha256=EXCLUDED.manifest_sha256,
       source_files_sha256=EXCLUDED.source_files_sha256, run_id=EXCLUDED.run_id,
       fetched_at=EXCLUDED.fetched_at, finished_at=EXCLUDED.finished_at,
       source_snapshot_id=EXCLUDED.source_snapshot_id, updated_at=now()
      WHERE existing.fetched_at <= EXCLUDED.fetched_at
        AND (existing.manifest_sha256 <> EXCLUDED.manifest_sha256
          OR existing.source_files_sha256 <> EXCLUDED.source_files_sha256)
      RETURNING payment_id`,
      [
        paymentId,
        decimal(paymentAmount),
        sentOn,
        startDate,
        endDate,
        name,
        recipientId,
        orders.length,
        adSpend.length,
        decimal(orderTotal),
        decimal(adTotal),
        snapshotPath,
        sourceFilesSha256["manifest.json"],
        JSON.stringify(sourceFilesSha256),
        runId,
        fetchedAt,
        finishedAt,
        options.sourceSnapshotId ?? null,
        accountKey,
      ],
    );
    if (!upsert.rowCount) {
      const current = await client.query<{
        identical: boolean;
        newer: boolean;
      }>(
        `SELECT manifest_sha256=$3 AND source_files_sha256=$4::jsonb AS identical,
          fetched_at>$2::timestamptz AS newer
          FROM public.ezcater_portal_payments WHERE payment_id=$1 AND account_key=$5`,
        [
          paymentId,
          fetchedAt,
          sourceFilesSha256["manifest.json"],
          JSON.stringify(sourceFilesSha256),
          accountKey,
        ],
      );
      if (current.rows[0]?.identical) {
        // Archive backfills can attach durable evidence to an existing exact
        // import without rewriting its financial rows or update timestamps.
        if (options.sourceSnapshotId)
          await client.query(
            `UPDATE public.ezcater_portal_payments SET source_snapshot_id=$2
            WHERE payment_id=$1 AND account_key=$3 AND source_snapshot_id IS DISTINCT FROM $2::uuid`,
            [paymentId, options.sourceSnapshotId, accountKey],
          );
        await client.query("COMMIT");
        return result;
      }
      if (current.rows[0]?.newer)
        throw new Error("Stale ezCater financial snapshot");
      throw new Error("Could not resolve current ezCater financial snapshot");
    }
    await client.query(
      "DELETE FROM public.ezcater_portal_payment_orders WHERE payment_id=$1 AND account_key=$2",
      [paymentId, accountKey],
    );
    await client.query(
      "DELETE FROM public.ezcater_portal_payment_ad_spend WHERE payment_id=$1 AND account_key=$2",
      [paymentId, accountKey],
    );
    for (const row of orders)
      await client.query(
        `INSERT INTO public.ezcater_portal_payment_orders
      (payment_id,payment_item_id,order_id,order_uuid,order_number,store_number,
       amount_paid,food_total,commission,sales_tax,payment_transaction_fee,caterer_total_due,
       raw_financial_row,source_order_line,source_workbook_row,account_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          paymentId,
          row.paymentItemId,
          row.orderId,
          row.orderUuid,
          row.orderNumber,
          row.storeNumber,
          row.amountPaid,
          row.foodTotal,
          row.commission,
          row.salesTax,
          row.paymentTransactionFee,
          row.catererTotalDue,
          JSON.stringify(row.rawFinancialRow),
          row.sourceOrderLine,
          row.sourceWorkbookRow,
          accountKey,
        ],
      );
    for (const row of adSpend)
      await client.query(
        `INSERT INTO public.ezcater_portal_payment_ad_spend
      (payment_id,row_index,store_number,transaction_date,charge_type,cost,tax,credit,total,order_count,raw_financial_row,account_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          paymentId,
          row.rowIndex,
          row.storeNumber,
          row.transactionDate,
          row.chargeType,
          row.cost,
          row.tax,
          row.credit,
          row.total,
          row.orderCount,
          JSON.stringify(row.rawFinancialRow),
          accountKey,
        ],
      );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return result;
}

const PAYMENT_SELECT = `SELECT payment_id AS "paymentId", account_key AS "accountKey", amount::text AS amount,
  sent_on::text AS "sentOn", start_date::text AS "startDate", end_date::text AS "endDate",
  name, recipient_id AS "recipientId", order_count AS "orderCount", ad_spend_count AS "adSpendCount",
  order_payout_total::text AS "orderPayoutTotal", advertising_total::text AS "advertisingTotal",
  snapshot_path AS "snapshotPath", manifest_sha256 AS "manifestSha256", source_files_sha256 AS "sourceFilesSha256",
  source_snapshot_id AS "sourceSnapshotId",
  run_id AS "runId", fetched_at AS "fetchedAt", finished_at AS "finishedAt", imported_at AS "importedAt", updated_at AS "updatedAt"
  FROM public.ezcater_portal_payments`;

function paymentResult(row: FinancialPayment): FinancialPayment {
  return {
    ...row,
    fetchedAt: new Date(row.fetchedAt).toISOString(),
    finishedAt:
      row.finishedAt === null ? null : new Date(row.finishedAt).toISOString(),
    importedAt: new Date(row.importedAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/** Latest imported payments, newest sent date first; limit must be 1..1000. */
export async function listFinancialPayments(
  accountKey: string,
  limit = 100,
  options: Pick<StorageOptions, "pool"> = {},
): Promise<FinancialPayment[]> {
  getPortalAccount(accountKey);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Payment limit must be between 1 and 1000");
  const db = await storagePool(options);
  const result = await db.query<FinancialPayment>(
    `${PAYMENT_SELECT} WHERE account_key=$2 ORDER BY sent_on DESC, payment_id LIMIT $1`,
    [limit, accountKey],
  );
  return result.rows.map(paymentResult);
}

/** Returns null when absent. Financial children are read in one consistent snapshot. */
export async function financialPaymentDetail(
  accountKey: string,
  paymentId: string,
  options: Pick<StorageOptions, "pool"> = {},
): Promise<FinancialPaymentDetail | null> {
  getPortalAccount(accountKey);
  identifier(paymentId, "payment id");
  const db = await storagePool(options);
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const payment = await client.query<FinancialPayment>(
      `${PAYMENT_SELECT} WHERE payment_id=$1 AND account_key=$2`,
      [paymentId, accountKey],
    );
    if (!payment.rows.length) {
      await client.query("COMMIT");
      return null;
    }
    const orders = await client.query<FinancialPaymentOrder>(
      `SELECT payment_id AS "paymentId", account_key AS "accountKey", payment_item_id AS "paymentItemId",
      order_id AS "orderId", order_uuid::text AS "orderUuid", order_number AS "orderNumber", store_number AS "storeNumber",
      amount_paid::text AS "amountPaid", food_total::text AS "foodTotal", commission::text AS commission,
      sales_tax::text AS "salesTax", payment_transaction_fee::text AS "paymentTransactionFee", caterer_total_due::text AS "catererTotalDue",
      raw_financial_row AS "rawFinancialRow", source_order_line AS "sourceOrderLine", source_workbook_row AS "sourceWorkbookRow"
      FROM public.ezcater_portal_payment_orders WHERE payment_id=$1 AND account_key=$2 ORDER BY source_order_line`,
      [paymentId, accountKey],
    );
    const adSpend = await client.query<FinancialPaymentAdSpend>(
      `SELECT payment_id AS "paymentId", account_key AS "accountKey", row_index AS "rowIndex", store_number AS "storeNumber",
      replace(transaction_date::text, ' ', 'T') AS "transactionDate", charge_type AS "chargeType", cost::text AS cost, tax::text AS tax,
      credit::text AS credit, total::text AS total, order_count AS "orderCount", raw_financial_row AS "rawFinancialRow"
      FROM public.ezcater_portal_payment_ad_spend WHERE payment_id=$1 AND account_key=$2 ORDER BY row_index`,
      [paymentId, accountKey],
    );
    await client.query("COMMIT");
    return {
      payment: paymentResult(payment.rows[0]),
      orders: orders.rows,
      adSpend: adSpend.rows,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
