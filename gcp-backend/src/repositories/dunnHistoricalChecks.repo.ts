import { pool } from "../config/db";

export type DunnHistoricalCheckRecord = {
  historicalCheckId: string;
  checkId: string;
  referenceNumber: string | null;
  checkNumber: string | null;
  storeId: string;
  storeKey: string;
  storeName: string;
  businessDate: string;
  checkTimestamp: string | null;
  status: string | null;
  terminalName: string | null;
  orderTypeName: string | null;
  orderChannelName: string | null;
  itemCount: number | null;
  grossSalesAmount: string | null;
  discountAmount: string | null;
  netSalesAmount: string | null;
  taxAmount: string | null;
  serviceChargeAmount: string | null;
  tipAmount: string | null;
  amountDue: string | null;
  amountPaid: string | null;
};

export type DunnHistoricalCheckDetailRecord = DunnHistoricalCheckRecord & {
  sourceSystem: string;
  sourceStoreId: string;
  receiptPayload: unknown;
  receiptText: string | null;
  sanitizerVersion: string | null;
};

export type DunnHistoricalCheckCursor = {
  businessDate: string;
  historicalCheckId: string;
};

export type DunnHistoricalCheckStoreRecord = {
  storeId: string;
  storeKey: string;
  name: string;
  isActive: boolean;
};

export type DunnHistoricalCheckStoreMetadataRecord = {
  stores: DunnHistoricalCheckStoreRecord[];
  availability: {
    startDate: string | null;
    endDate: string | null;
  };
};

export type DunnHistoricalCheckTotalsRecord = {
  checkCount: number;
  itemCount: number;
  grossSalesAmount: string;
  discountAmount: string;
  netSalesAmount: string;
  taxAmount: string;
  serviceChargeAmount: string;
  tipAmount: string;
  amountDue: string;
  amountPaid: string;
};

export type ListDunnHistoricalCheckRecordsInput = {
  brandKey: "dunn_brothers";
  allowedStoreIds: number[];
  startDate: string;
  endDate: string;
  storeId: number | null;
  checkId: string | null;
  status: string | null;
  cursor: DunnHistoricalCheckCursor | null;
  limit: number;
};

export type SummarizeDunnHistoricalCheckRecordsInput = Omit<
  ListDunnHistoricalCheckRecordsInput,
  "cursor" | "limit"
>;

type HistoricalCheckRow = {
  historical_check_id: string;
  check_id: string;
  reference_number: string | null;
  check_number: string | null;
  store_id: string;
  store_key: string;
  store_name: string;
  business_date: string;
  check_ts: string | null;
  status: string | null;
  terminal_name: string | null;
  order_type_name: string | null;
  order_channel_name: string | null;
  items_sold_count: number | null;
  gross_sales_cents: string | null;
  discounts_cents: string | null;
  net_sales_cents: string | null;
  taxes_cents: string | null;
  service_charges_cents: string | null;
  tips_cents: string | null;
  amount_due_cents: string | null;
  amount_paid_cents: string | null;
};

type HistoricalCheckDetailRow = HistoricalCheckRow & {
  source_system: string;
  source_store_id: string;
  receipt_payload: unknown;
  receipt_text: string | null;
  text_sanitizer_version: string | null;
};

type HistoricalCheckTotalsRow = {
  check_count: string;
  item_count: string;
  gross_sales_cents: string;
  discounts_cents: string;
  net_sales_cents: string;
  taxes_cents: string;
  service_charges_cents: string;
  tips_cents: string;
  amount_due_cents: string;
  amount_paid_cents: string;
};

const CHECK_COLUMNS = `
  historical_check.id::text AS historical_check_id,
  historical_check.source_check_id AS check_id,
  historical_check.reference_number,
  historical_check.check_number,
  historical_check.store_id::text AS store_id,
  store.store_key,
  store.display_name AS store_name,
  to_char(historical_check.business_date, 'YYYY-MM-DD') AS business_date,
  to_char(
    historical_check.check_ts,
    'YYYY-MM-DD"T"HH24:MI:SS.MS'
  ) AS check_ts,
  historical_check.status,
  historical_check.terminal_name,
  historical_check.order_type_name,
  historical_check.order_channel_name,
  historical_check.items_sold_count,
  historical_check.gross_sales_cents::text AS gross_sales_cents,
  historical_check.discounts_cents::text AS discounts_cents,
  historical_check.net_sales_cents::text AS net_sales_cents,
  historical_check.taxes_cents::text AS taxes_cents,
  historical_check.service_charges_cents::text AS service_charges_cents,
  historical_check.tips_cents::text AS tips_cents,
  historical_check.amount_due_cents::text AS amount_due_cents,
  historical_check.amount_paid_cents::text AS amount_paid_cents
`;

/** Convert signed integer cents without passing through IEEE-754 numbers. */
function centsToAmount(value: string | null): string | null {
  if (value === null) return null;
  const cents = BigInt(value);
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

function bigintToSafeNumber(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${label} exceeds the safe integer range`);
  }
  return parsed;
}

function zeroTotals(): DunnHistoricalCheckTotalsRecord {
  return {
    checkCount: 0,
    itemCount: 0,
    grossSalesAmount: "0.00",
    discountAmount: "0.00",
    netSalesAmount: "0.00",
    taxAmount: "0.00",
    serviceChargeAmount: "0.00",
    tipAmount: "0.00",
    amountDue: "0.00",
    amountPaid: "0.00",
  };
}

function mapCheck(row: HistoricalCheckRow): DunnHistoricalCheckRecord {
  return {
    historicalCheckId: row.historical_check_id,
    checkId: row.check_id,
    referenceNumber: row.reference_number,
    checkNumber: row.check_number,
    storeId: row.store_id,
    storeKey: row.store_key,
    storeName: row.store_name,
    businessDate: row.business_date,
    checkTimestamp: row.check_ts,
    status: row.status,
    terminalName: row.terminal_name,
    orderTypeName: row.order_type_name,
    orderChannelName: row.order_channel_name,
    itemCount: row.items_sold_count,
    grossSalesAmount: centsToAmount(row.gross_sales_cents),
    discountAmount: centsToAmount(row.discounts_cents),
    netSalesAmount: centsToAmount(row.net_sales_cents),
    taxAmount: centsToAmount(row.taxes_cents),
    serviceChargeAmount: centsToAmount(row.service_charges_cents),
    tipAmount: centsToAmount(row.tips_cents),
    amountDue: centsToAmount(row.amount_due_cents),
    amountPaid: centsToAmount(row.amount_paid_cents),
  };
}

/** Return authorized check-bearing stores (including inactive) and their bounds. */
export async function listDunnHistoricalCheckStoreRecords(input: {
  brandKey: "dunn_brothers";
  allowedStoreIds: number[];
}): Promise<DunnHistoricalCheckStoreMetadataRecord> {
  if (input.allowedStoreIds.length === 0) {
    return { stores: [], availability: { startDate: null, endDate: null } };
  }
  const { rows } = await pool.query<{
    store_id: string;
    store_key: string;
    name: string;
    is_active: boolean;
    start_date: string;
    end_date: string;
  }>(
    `
      SELECT
        store.id::text AS store_id,
        store.store_key,
        store.display_name AS name,
        store.is_active,
        to_char(bounds.start_date, 'YYYY-MM-DD') AS start_date,
        to_char(bounds.end_date, 'YYYY-MM-DD') AS end_date
      FROM public.stores store
      INNER JOIN LATERAL (
        SELECT
          (
            SELECT historical_check.business_date
            FROM public.dunn_historical_checks historical_check
            WHERE historical_check.brand_key = store.brand_key
              AND historical_check.store_id = store.id
            ORDER BY historical_check.business_date ASC, historical_check.id ASC
            LIMIT 1
          ) AS start_date,
          (
            SELECT historical_check.business_date
            FROM public.dunn_historical_checks historical_check
            WHERE historical_check.brand_key = store.brand_key
              AND historical_check.store_id = store.id
            ORDER BY historical_check.business_date DESC, historical_check.id DESC
            LIMIT 1
          ) AS end_date
      ) bounds ON bounds.start_date IS NOT NULL
      WHERE store.brand_key = $1
        AND store.id = ANY($2::bigint[])
      ORDER BY lower(store.display_name), store.store_key, store.id
    `,
    [input.brandKey, input.allowedStoreIds],
  );
  return {
    stores: rows.map((row) => ({
      storeId: row.store_id,
      storeKey: row.store_key,
      name: row.name,
      isActive: row.is_active,
    })),
    availability: {
      startDate:
        rows.reduce<string | null>(
          (minimum, row) =>
            minimum === null || row.start_date < minimum
              ? row.start_date
              : minimum,
          null,
        ) ?? null,
      endDate:
        rows.reduce<string | null>(
          (maximum, row) =>
            maximum === null || row.end_date > maximum ? row.end_date : maximum,
          null,
        ) ?? null,
    },
  };
}

/**
 * Search the Postgres serving table only. The caller supplies the complete
 * store authorization scope, which remains in the SQL even when one store is
 * selected explicitly.
 */
export async function listDunnHistoricalCheckRecords(
  input: ListDunnHistoricalCheckRecordsInput,
): Promise<DunnHistoricalCheckRecord[]> {
  if (input.allowedStoreIds.length === 0) return [];

  const { rows } = await pool.query<HistoricalCheckRow>(
    `
      SELECT ${CHECK_COLUMNS}
      FROM public.dunn_historical_checks historical_check
      INNER JOIN public.stores store
        ON store.brand_key = historical_check.brand_key
       AND store.id = historical_check.store_id
      WHERE historical_check.brand_key = $1
        AND historical_check.store_id = ANY($2::bigint[])
        AND historical_check.business_date BETWEEN $3::date AND $4::date
        AND ($5::bigint IS NULL OR historical_check.store_id = $5::bigint)
        AND (
          $6::text IS NULL
          OR historical_check.source_check_id = $6::text
          OR historical_check.reference_number = $6::text
          OR historical_check.check_number = $6::text
        )
        AND ($7::text IS NULL OR historical_check.status = $7::text)
        AND (
          $8::date IS NULL
          OR historical_check.business_date < $8::date
          OR (
            historical_check.business_date = $8::date
            AND historical_check.id < $9::bigint
          )
        )
      ORDER BY historical_check.business_date DESC, historical_check.id DESC
      LIMIT $10::integer
    `,
    [
      input.brandKey,
      input.allowedStoreIds,
      input.startDate,
      input.endDate,
      input.storeId,
      input.checkId,
      input.status,
      input.cursor?.businessDate ?? null,
      input.cursor?.historicalCheckId ?? null,
      input.limit + 1,
    ],
  );
  return rows.map(mapCheck);
}

/** Aggregate every authorized check matching the filters, not one page. */
export async function summarizeDunnHistoricalCheckRecords(
  input: SummarizeDunnHistoricalCheckRecordsInput,
): Promise<DunnHistoricalCheckTotalsRecord> {
  if (input.allowedStoreIds.length === 0) return zeroTotals();

  const { rows } = await pool.query<HistoricalCheckTotalsRow>(
    `
      SELECT
        COUNT(*)::text AS check_count,
        COALESCE(SUM(historical_check.items_sold_count), 0)::text AS item_count,
        COALESCE(SUM(historical_check.gross_sales_cents), 0)::text AS gross_sales_cents,
        COALESCE(SUM(historical_check.discounts_cents), 0)::text AS discounts_cents,
        COALESCE(SUM(historical_check.net_sales_cents), 0)::text AS net_sales_cents,
        COALESCE(SUM(historical_check.taxes_cents), 0)::text AS taxes_cents,
        COALESCE(SUM(historical_check.service_charges_cents), 0)::text AS service_charges_cents,
        COALESCE(SUM(historical_check.tips_cents), 0)::text AS tips_cents,
        COALESCE(SUM(historical_check.amount_due_cents), 0)::text AS amount_due_cents,
        COALESCE(SUM(historical_check.amount_paid_cents), 0)::text AS amount_paid_cents
      FROM public.dunn_historical_checks historical_check
      WHERE historical_check.brand_key = $1
        AND historical_check.store_id = ANY($2::bigint[])
        AND historical_check.business_date BETWEEN $3::date AND $4::date
        AND ($5::bigint IS NULL OR historical_check.store_id = $5::bigint)
        AND (
          $6::text IS NULL
          OR historical_check.source_check_id = $6::text
          OR historical_check.reference_number = $6::text
          OR historical_check.check_number = $6::text
        )
        AND ($7::text IS NULL OR historical_check.status = $7::text)
    `,
    [
      input.brandKey,
      input.allowedStoreIds,
      input.startDate,
      input.endDate,
      input.storeId,
      input.checkId,
      input.status,
    ],
  );
  const row = rows[0];
  if (!row) return zeroTotals();
  return {
    checkCount: bigintToSafeNumber(row.check_count, "check count"),
    itemCount: bigintToSafeNumber(row.item_count, "item count"),
    grossSalesAmount: centsToAmount(row.gross_sales_cents) ?? "0.00",
    discountAmount: centsToAmount(row.discounts_cents) ?? "0.00",
    netSalesAmount: centsToAmount(row.net_sales_cents) ?? "0.00",
    taxAmount: centsToAmount(row.taxes_cents) ?? "0.00",
    serviceChargeAmount: centsToAmount(row.service_charges_cents) ?? "0.00",
    tipAmount: centsToAmount(row.tips_cents) ?? "0.00",
    amountDue: centsToAmount(row.amount_due_cents) ?? "0.00",
    amountPaid: centsToAmount(row.amount_paid_cents) ?? "0.00",
  };
}

/** Exact primary-key lookup that still applies the user's full store scope. */
export async function getDunnHistoricalCheckDetailRecord(input: {
  brandKey: "dunn_brothers";
  allowedStoreIds: number[];
  historicalCheckId: string;
}): Promise<DunnHistoricalCheckDetailRecord | null> {
  if (input.allowedStoreIds.length === 0) return null;

  const { rows } = await pool.query<HistoricalCheckDetailRow>(
    `
      SELECT
        ${CHECK_COLUMNS},
        historical_check.source_system,
        historical_check.source_store_id,
        receipt.receipt_payload,
        receipt.receipt_text,
        receipt.text_sanitizer_version
      FROM public.dunn_historical_checks historical_check
      INNER JOIN public.stores store
        ON store.brand_key = historical_check.brand_key
       AND store.id = historical_check.store_id
      LEFT JOIN public.dunn_historical_check_receipts receipt
        ON receipt.brand_key = historical_check.brand_key
       AND receipt.store_id = historical_check.store_id
       AND receipt.historical_check_id = historical_check.id
      WHERE historical_check.brand_key = $1
        AND historical_check.store_id = ANY($2::bigint[])
        AND historical_check.id = $3::bigint
      LIMIT 1
    `,
    [input.brandKey, input.allowedStoreIds, input.historicalCheckId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...mapCheck(row),
    sourceSystem: row.source_system,
    sourceStoreId: row.source_store_id,
    receiptPayload: row.receipt_payload,
    receiptText: row.receipt_text,
    sanitizerVersion: row.text_sanitizer_version,
  };
}
