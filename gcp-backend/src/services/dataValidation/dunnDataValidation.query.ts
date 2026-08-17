const DUNN_VALIDATION_TABLE = "gcp_silver.dunn_check_validation_store_day_v1";

function sqlDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid Dunn validation date: ${value}`);
  }
  return value;
}

export function buildDunnDataValidationQuery(input: {
  startDate: string;
  endDate: string;
}): string {
  const startDate = sqlDate(input.startDate);
  const endDate = sqlDate(input.endDate);

  return `
SELECT
  store_id,
  store_name,
  CAST(business_date AS varchar) AS business_date,
  required_source_dataset,
  authority_reason,
  source_store_day_present,
  expected_transactions,
  expected_net_sales_cents,
  expected_net_sales_source,
  expected_transactions_source,
  actual_transactions,
  actual_net_sales_cents,
  raw_net_sales_cents,
  source_check_rows,
  non_reporting_check_rows,
  CAST(latest_ingested_at AS varchar) AS latest_ingested_at,
  transaction_difference,
  sales_difference_cents,
  raw_sales_difference_cents,
  sales_tolerance_cents,
  quality_status,
  CAST(materialized_at AS varchar) AS materialized_at
FROM ${DUNN_VALIDATION_TABLE}
WHERE is_required_source
  AND business_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
ORDER BY business_date, try_cast(store_id AS integer)
  `.trim();
}

export const dunnDataValidationQueryTestUtils = {
  validationTable: DUNN_VALIDATION_TABLE,
};
