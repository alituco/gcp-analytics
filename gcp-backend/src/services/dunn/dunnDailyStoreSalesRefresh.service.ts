import { pool } from "../../config/db";

const BRAND_KEY = "dunn_brothers";

function assertYmd(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`invalid Dunn refresh date: ${value}`);
  }
}

function resolvedCte(): string {
  return `
    WITH source_keys AS (
      SELECT brand_key, store_id, business_date
      FROM public.plum_daily_store_sales
      WHERE brand_key = $1
        AND business_date BETWEEN $2::date AND $3::date
      UNION
      SELECT brand_key, store_id, business_date
      FROM public.dunn_check_daily_store_sales
      WHERE brand_key = $1
        AND business_date BETWEEN $2::date AND $3::date
    ),
    joined AS (
      SELECT
        keys.brand_key,
        keys.store_id,
        keys.business_date,
        scraped.id AS scraped_id,
        scraped.trans_count AS scraped_trans_count,
        scraped.net_sales AS scraped_net_sales,
        scraped.gross_sales AS scraped_gross_sales,
        scraped.tax AS scraped_tax,
        scraped.scraped_at,
        scraped.no_data AS scraped_no_data,
        scraped.source AS scraped_source,
        checked.id AS check_id,
        checked.check_count,
        checked.net_sales AS check_net_sales,
        checked.gross_sales AS check_gross_sales,
        checked.tax AS check_tax,
        checked.source_system AS check_source_system,
        checked.refreshed_at AS check_refreshed_at
      FROM source_keys keys
      LEFT JOIN public.plum_daily_store_sales scraped
        ON scraped.brand_key = keys.brand_key
       AND scraped.store_id = keys.store_id
       AND scraped.business_date = keys.business_date
      LEFT JOIN public.dunn_check_daily_store_sales checked
        ON checked.brand_key = keys.brand_key
       AND checked.store_id = keys.store_id
       AND checked.business_date = keys.business_date
    ),
    resolved AS (
      SELECT
        brand_key,
        store_id,
        business_date,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_trans_count > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN scraped_trans_count
          ELSE COALESCE(check_count, scraped_trans_count, 0)
        END::integer AS trans_count,
        CASE
          WHEN scraped_id IS NOT NULL AND scraped_no_data = false
            THEN scraped_net_sales
          ELSE COALESCE(check_net_sales, scraped_net_sales, 0)
        END::numeric(18, 2) AS net_sales,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_gross_sales > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN scraped_gross_sales
          ELSE COALESCE(check_gross_sales, scraped_gross_sales, 0)
        END::numeric(18, 2) AS gross_sales,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_tax > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN scraped_tax
          ELSE COALESCE(check_tax, scraped_tax, 0)
        END::numeric(18, 2) AS tax,
        CASE
          WHEN scraped_id IS NOT NULL AND scraped_no_data = false
            THEN CASE scraped_source
              WHEN 'altametrics' THEN 'altametrics_daily_scrape'
              ELSE 'plum_daily_scrape'
            END
          WHEN check_source_system = 'legacy' THEN 'legacy_checks'
          ELSE 'plum_checks'
        END AS net_sales_source,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_trans_count > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN CASE scraped_source
              WHEN 'altametrics' THEN 'altametrics_daily_scrape'
              ELSE 'plum_daily_scrape'
            END
          WHEN check_source_system = 'legacy' THEN 'legacy_checks'
          ELSE 'plum_checks'
        END AS trans_count_source,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_gross_sales > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN CASE scraped_source
              WHEN 'altametrics' THEN 'altametrics_daily_scrape'
              ELSE 'plum_daily_scrape'
            END
          WHEN check_source_system = 'legacy' THEN 'legacy_checks'
          ELSE 'plum_checks'
        END AS gross_sales_source,
        CASE
          WHEN scraped_id IS NOT NULL
           AND scraped_no_data = false
           AND (
             scraped_tax > 0
             OR scraped_net_sales = 0
             OR check_id IS NULL
           )
            THEN CASE scraped_source
              WHEN 'altametrics' THEN 'altametrics_daily_scrape'
              ELSE 'plum_daily_scrape'
            END
          WHEN check_source_system = 'legacy' THEN 'legacy_checks'
          ELSE 'plum_checks'
        END AS tax_source,
        (scraped_id IS NOT NULL) AS has_scraped_row,
        (check_id IS NOT NULL) AS has_check_row,
        GREATEST(
          COALESCE(scraped_at, '-infinity'::timestamptz),
          COALESCE(check_refreshed_at, '-infinity'::timestamptz)
        ) AS source_refreshed_at
      FROM joined
    )
  `;
}

export async function refreshDunnDailyStoreSales(
  startDate: string,
  endDate: string,
): Promise<number> {
  assertYmd(startDate);
  assertYmd(endDate);
  if (endDate < startDate) {
    throw new Error("Dunn refresh end date cannot precede start date");
  }

  const client = await pool.connect();
  const params = [BRAND_KEY, startDate, endDate];
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `${resolvedCte()}
        INSERT INTO public.dunn_daily_store_sales (
          brand_key, store_id, business_date, trans_count, net_sales,
          gross_sales, tax, net_sales_source, trans_count_source,
          gross_sales_source, tax_source, has_scraped_row, has_check_row,
          source_refreshed_at, materialized_at
        )
        SELECT
          brand_key, store_id, business_date, trans_count, net_sales,
          gross_sales, tax, net_sales_source, trans_count_source,
          gross_sales_source, tax_source, has_scraped_row, has_check_row,
          source_refreshed_at, now()
        FROM resolved
        ON CONFLICT (brand_key, store_id, business_date)
        DO UPDATE SET
          trans_count = EXCLUDED.trans_count,
          net_sales = EXCLUDED.net_sales,
          gross_sales = EXCLUDED.gross_sales,
          tax = EXCLUDED.tax,
          net_sales_source = EXCLUDED.net_sales_source,
          trans_count_source = EXCLUDED.trans_count_source,
          gross_sales_source = EXCLUDED.gross_sales_source,
          tax_source = EXCLUDED.tax_source,
          has_scraped_row = EXCLUDED.has_scraped_row,
          has_check_row = EXCLUDED.has_check_row,
          source_refreshed_at = EXCLUDED.source_refreshed_at,
          materialized_at = EXCLUDED.materialized_at,
          updated_at = now()
      `,
      params,
    );
    await client.query("COMMIT");
    return result.rowCount ?? 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
