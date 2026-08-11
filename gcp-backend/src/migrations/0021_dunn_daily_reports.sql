BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_daily_report_store_groups (
  store_id bigint PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  report_group text NOT NULL,
  display_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_daily_report_store_groups_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_daily_report_store_groups_group_check
    CHECK (report_group IN ('corporate', 'zone_1', 'zone_2')),
  CONSTRAINT dunn_daily_report_store_groups_order_check
    CHECK (display_order > 0),
  CONSTRAINT dunn_daily_report_store_groups_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS dunn_daily_report_store_groups_sort_idx
  ON public.dunn_daily_report_store_groups (report_group, display_order, store_id);

-- Lakeville is blank/non-comp in the current Dunn reporting workbook.
UPDATE public.stores
SET comp = false,
    updated_at = now()
WHERE brand_key = 'dunn_brothers'
  AND store_key ~ '^[0-9]+$'
  AND COALESCE(NULLIF(ltrim(store_key, '0'), ''), '0')::int = 232;

WITH group_seed(store_id_num, report_group, display_order) AS (
  VALUES
    (6,   'corporate', 1),
    (236, 'corporate', 2),
    (252, 'corporate', 3),
    (217, 'corporate', 4),
    (33,  'zone_1', 1),
    (51,  'zone_1', 2),
    (52,  'zone_1', 3),
    (97,  'zone_1', 4),
    (159, 'zone_1', 5),
    (186, 'zone_1', 6),
    (190, 'zone_1', 7),
    (220, 'zone_1', 8),
    (227, 'zone_1', 9),
    (235, 'zone_1', 10),
    (219, 'zone_1', 11),
    (239, 'zone_1', 12),
    (199, 'zone_1', 13),
    (253, 'zone_1', 14),
    (237, 'zone_1', 15),
    (247, 'zone_1', 16),
    (249, 'zone_1', 17),
    (7,   'zone_2', 1),
    (20,  'zone_2', 2),
    (22,  'zone_2', 3),
    (109, 'zone_2', 4),
    (23,  'zone_2', 5),
    (29,  'zone_2', 6),
    (31,  'zone_2', 7),
    (41,  'zone_2', 8),
    (42,  'zone_2', 9),
    (47,  'zone_2', 10),
    (94,  'zone_2', 11),
    (110, 'zone_2', 12),
    (120, 'zone_2', 13),
    (144, 'zone_2', 14),
    (150, 'zone_2', 15),
    (152, 'zone_2', 16),
    (160, 'zone_2', 17),
    (171, 'zone_2', 18),
    (221, 'zone_2', 19),
    (238, 'zone_2', 20),
    (250, 'zone_2', 21)
)
INSERT INTO public.dunn_daily_report_store_groups (
  store_id,
  brand_key,
  report_group,
  display_order
)
SELECT
  s.id,
  s.brand_key,
  seed.report_group,
  seed.display_order
FROM group_seed seed
JOIN public.stores s
  ON s.brand_key = 'dunn_brothers'
 AND s.store_key ~ '^[0-9]+$'
 AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = seed.store_id_num
ON CONFLICT (store_id) DO UPDATE SET
  report_group = EXCLUDED.report_group,
  display_order = EXCLUDED.display_order,
  updated_at = now();

INSERT INTO public.report_delivery_configs (
  brand_key,
  report_key,
  store_mode,
  schedule_enabled,
  schedule_cron,
  schedule_timezone,
  manual_send_enabled,
  is_active,
  email_subject_template,
  email_body_template
)
VALUES (
  'dunn_brothers',
  'plum_daily_sales',
  'include',
  true,
  '30 3 * * *',
  'America/Los_Angeles',
  true,
  true,
  'Dunn Brothers Daily Sales Reports ({asOf})',
  E'Hello Dunn Brothers Team,\n\nAttached are the Dunn Brothers Daily Sales and Traffic reports for {asOf}.\n\nStores included: {storeCount}.'
)
ON CONFLICT (brand_key, report_key) DO NOTHING;

WITH selected_store_ids(store_id_num) AS (
  VALUES
    (6), (236), (252), (217),
    (33), (51), (52), (97), (159), (186), (190), (220), (227),
    (235), (219), (239), (199), (253), (237), (247), (249),
    (7), (20), (22), (109), (23), (29), (31), (41), (42), (47),
    (94), (110), (120), (144), (150), (152), (160), (171), (221),
    (238), (250)
), dunn_config AS (
  SELECT id
  FROM public.report_delivery_configs
  WHERE brand_key = 'dunn_brothers'
    AND report_key = 'plum_daily_sales'
)
INSERT INTO public.report_delivery_selected_stores (config_id, store_id_num)
SELECT dunn_config.id, selected_store_ids.store_id_num
FROM dunn_config
CROSS JOIN selected_store_ids
ON CONFLICT (config_id, store_id_num) DO NOTHING;

INSERT INTO public.report_delivery_recipients (config_id, email, is_active)
SELECT
  id,
  'aaltaraif@galacapitalpartners.com',
  true
FROM public.report_delivery_configs
WHERE brand_key = 'dunn_brothers'
  AND report_key = 'plum_daily_sales'
ON CONFLICT (config_id, (lower(email))) DO UPDATE SET
  is_active = true,
  updated_at = now();

COMMIT;
