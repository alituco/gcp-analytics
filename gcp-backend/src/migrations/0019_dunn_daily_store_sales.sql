BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_daily_store_sales (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  trans_count integer NOT NULL,
  net_sales numeric(18, 2) NOT NULL,
  gross_sales numeric(18, 2) NOT NULL,
  tax numeric(18, 2) NOT NULL,
  net_sales_source text NOT NULL,
  trans_count_source text NOT NULL,
  gross_sales_source text NOT NULL,
  tax_source text NOT NULL,
  has_scraped_row boolean NOT NULL,
  has_check_row boolean NOT NULL,
  source_refreshed_at timestamptz NOT NULL,
  materialized_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_store_sales_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_store_sales_trans_count_check
    CHECK (trans_count >= 0),
  CONSTRAINT dunn_daily_store_sales_net_sales_check
    CHECK (net_sales >= 0),
  CONSTRAINT dunn_daily_store_sales_gross_sales_check
    CHECK (gross_sales >= 0),
  CONSTRAINT dunn_daily_store_sales_tax_check
    CHECK (tax >= 0),
  CONSTRAINT dunn_daily_store_sales_net_source_check
    CHECK (
      net_sales_source = ANY (
        ARRAY[
          'plum_daily_scrape'::text,
          'altametrics_daily_scrape'::text,
          'legacy_checks'::text,
          'plum_checks'::text
        ]
      )
    ),
  CONSTRAINT dunn_daily_store_sales_trans_source_check
    CHECK (
      trans_count_source = ANY (
        ARRAY[
          'plum_daily_scrape'::text,
          'altametrics_daily_scrape'::text,
          'legacy_checks'::text,
          'plum_checks'::text
        ]
      )
    ),
  CONSTRAINT dunn_daily_store_sales_gross_source_check
    CHECK (
      gross_sales_source = ANY (
        ARRAY[
          'plum_daily_scrape'::text,
          'altametrics_daily_scrape'::text,
          'legacy_checks'::text,
          'plum_checks'::text
        ]
      )
    ),
  CONSTRAINT dunn_daily_store_sales_tax_source_check
    CHECK (
      tax_source = ANY (
        ARRAY[
          'plum_daily_scrape'::text,
          'altametrics_daily_scrape'::text,
          'legacy_checks'::text,
          'plum_checks'::text
        ]
      )
    ),
  CONSTRAINT dunn_daily_store_sales_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_daily_store_sales_uq
    UNIQUE (brand_key, store_id, business_date)
);

CREATE INDEX IF NOT EXISTS dunn_daily_store_sales_date_idx
  ON public.dunn_daily_store_sales (business_date, store_id);

CREATE INDEX IF NOT EXISTS dunn_daily_store_sales_store_date_idx
  ON public.dunn_daily_store_sales (store_id, business_date);

COMMIT;
