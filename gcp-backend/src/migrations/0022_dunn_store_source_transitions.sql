BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_store_source_transitions (
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  plum_start_date date NOT NULL,
  evidence text NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_store_source_transitions_pkey
    PRIMARY KEY (brand_key, store_id),
  CONSTRAINT dunn_store_source_transitions_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_store_source_transitions_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS dunn_store_source_transitions_date_idx
  ON public.dunn_store_source_transitions (plum_start_date, store_id);

CREATE TABLE IF NOT EXISTS public.dunn_daily_store_sales_repair_audit (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  repair_key text NOT NULL,
  previous_trans_count integer,
  previous_net_sales numeric(18, 2),
  previous_gross_sales numeric(18, 2),
  previous_tax numeric(18, 2),
  replacement_trans_count integer NOT NULL,
  replacement_net_sales numeric(18, 2) NOT NULL,
  replacement_gross_sales numeric(18, 2) NOT NULL,
  replacement_tax numeric(18, 2) NOT NULL,
  source_reference text NOT NULL,
  reason text NOT NULL,
  repaired_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_store_sales_repair_audit_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_store_sales_repair_audit_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT dunn_daily_store_sales_repair_audit_uq
    UNIQUE (brand_key, store_id, business_date, repair_key)
);

CREATE INDEX IF NOT EXISTS dunn_daily_store_sales_repair_audit_date_idx
  ON public.dunn_daily_store_sales_repair_audit (business_date, store_id);

-- These dates are the first store-days served by Plum during Dunn's staggered
-- QU-to-Plum migration. Store 006 begins on May 21 because May 21-25 contain
-- complete Plum totals alongside partial, lingering QU rows.
WITH seeded(store_id_num, plum_start_date) AS (
  VALUES
    (6, DATE '2025-05-21'),
    (7, DATE '2025-11-06'),
    (20, DATE '2025-11-13'),
    (22, DATE '2025-12-06'),
    (23, DATE '2025-10-18'),
    (29, DATE '2025-10-29'),
    (31, DATE '2025-11-07'),
    (33, DATE '2025-11-14'),
    (41, DATE '2025-10-30'),
    (42, DATE '2025-11-03'),
    (47, DATE '2025-10-31'),
    (51, DATE '2025-12-09'),
    (52, DATE '2025-12-11'),
    (94, DATE '2025-11-20'),
    (97, DATE '2025-12-18'),
    (109, DATE '2025-11-23'),
    (110, DATE '2025-11-11'),
    (120, DATE '2025-12-04'),
    (144, DATE '2025-11-04'),
    (150, DATE '2025-10-29'),
    (152, DATE '2025-10-28'),
    (159, DATE '2025-12-01'),
    (160, DATE '2025-12-02'),
    (171, DATE '2025-11-19'),
    (186, DATE '2025-10-23'),
    (190, DATE '2025-11-13'),
    (199, DATE '2025-10-10'),
    (217, DATE '2025-12-18'),
    (219, DATE '2025-12-08'),
    (220, DATE '2025-10-22'),
    (221, DATE '2025-11-07'),
    (227, DATE '2025-12-12'),
    (232, DATE '2025-12-07'),
    (235, DATE '2025-12-15'),
    (236, DATE '2025-06-11'),
    (237, DATE '2025-12-10'),
    (238, DATE '2025-10-06'),
    (239, DATE '2025-11-17'),
    (247, DATE '2025-12-16'),
    (249, DATE '2025-12-04'),
    (250, DATE '2025-11-21'),
    (252, DATE '2025-06-10'),
    (253, DATE '2025-10-08')
), resolved AS (
  SELECT
    s.brand_key,
    s.id AS store_id,
    seeded.plum_start_date,
    CASE
      WHEN seeded.store_id_num = 6
        THEN 'validated_daily_sales_overlap'
      ELSE 'dunn_transition_backfill_store_ranges_v1'
    END AS evidence,
    CASE
      WHEN seeded.store_id_num = 6
        THEN 'Complete Plum totals begin while partial QU rows linger through 2025-05-25.'
      ELSE NULL
    END AS notes
  FROM seeded
  JOIN public.stores s
    ON s.brand_key = 'dunn_brothers'
   AND s.store_key ~ '^[0-9]+$'
   AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = seeded.store_id_num
)
INSERT INTO public.dunn_store_source_transitions (
  brand_key,
  store_id,
  plum_start_date,
  evidence,
  notes
)
SELECT
  brand_key,
  store_id,
  plum_start_date,
  evidence,
  notes
FROM resolved
ON CONFLICT (brand_key, store_id)
DO UPDATE SET
  plum_start_date = EXCLUDED.plum_start_date,
  evidence = EXCLUDED.evidence,
  notes = EXCLUDED.notes,
  updated_at = now();

COMMIT;
