import type { Pool } from "pg";
import {
  invalid,
  identifier,
  type StorageOptions,
  type ValidatedFinancialSnapshot,
  type FinancialPayment,
  type FinancialPaymentOrder,
  type FinancialPaymentAdSpend,
  type FinancialPaymentDetail,
} from "../services/ezcaterPortal/financials/snapshotValidation.service";

export async function persistFinancialSnapshot(
  db: Pool,
  validated: ValidatedFinancialSnapshot,
  options: StorageOptions,
) {
  const {
    result,
    accountKey,
    paymentId,
    sourceFilesSha256,
    fetchedAt,
    snapshotPath,
    sentOn,
    startDate,
    endDate,
    name,
    recipientId,
    orders,
    adSpend,
    orderTotal,
    adTotal,
    paymentAmount,
    runId,
    finishedAt,
  } = validated;
  if (options.attachArchiveOnly && !options.sourceSnapshotId)
    invalid("archive attachment requires a source snapshot id");
  if (
    options.sourceSnapshotId !== undefined &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      options.sourceSnapshotId,
    )
  )
    invalid("source snapshot id is not a UUID");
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
        paymentAmount,
        sentOn,
        startDate,
        endDate,
        name,
        recipientId,
        orders.length,
        adSpend.length,
        orderTotal,
        adTotal,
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
  db: Pool,
): Promise<FinancialPayment[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Payment limit must be between 1 and 1000");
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
  db: Pool,
): Promise<FinancialPaymentDetail | null> {
  identifier(paymentId, "payment id");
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
