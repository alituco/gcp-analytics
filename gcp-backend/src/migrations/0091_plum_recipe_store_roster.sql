CREATE TABLE IF NOT EXISTS public.plum_discovered_store_rosters (
  brand_key text PRIMARY KEY,
  run_id bigint NOT NULL,
  stores jsonb NOT NULL CHECK (jsonb_typeof(stores) = 'array')
);

-- Recover the last complete discovery from audited store-days, including stores
-- that returned no sales rows. An incomplete or truncated audit cannot qualify.
CREATE FUNCTION public.refresh_plum_discovered_roster(only_run bigint)
RETURNS void LANGUAGE sql AS $$
WITH runs AS (
  SELECT id, rows_attempted, to_jsonb(r) AS audit
  FROM (SELECT * FROM public.plum_ingestion_runs WHERE brand_key='mooyah'
        AND (only_run IS NULL OR id=only_run) AND finished_at IS NOT NULL AND rows_attempted > 0 ORDER BY id DESC LIMIT 50) r
), days AS (
  SELECT id, rows_attempted, row->>'storeKey' AS key, row->>'businessDate' AS day
  FROM runs, jsonb_array_elements(nullif(audit->'upserted_rows','null'::jsonb)) AS row
  WHERE row->>'source'='plum_pos'
  UNION
  SELECT id, rows_attempted, row->>'storeKey', split_part(row->>'reason',':',1)
  FROM runs, jsonb_array_elements(nullif(audit->'failed_rows','null'::jsonb)) AS row
  WHERE row->>'reason' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}:missing_row$'
), latest AS (
  SELECT id FROM days WHERE key ~ '^[0-9]+$' AND day IS NOT NULL
  GROUP BY id, rows_attempted HAVING count(*)=rows_attempted
  AND count(DISTINCT key)*count(DISTINCT day)=rows_attempted ORDER BY id DESC LIMIT 1
), roster AS (
  SELECT DISTINCT d.id, d.key FROM days d JOIN latest USING(id)
)
INSERT INTO public.plum_discovered_store_rosters (brand_key,run_id,stores)
SELECT 'mooyah',r.id,jsonb_agg(jsonb_build_object('storeKey',r.key,'storeName',
  coalesce((SELECT min(display_name) FROM public.stores WHERE brand_key='mooyah'
            AND ltrim(store_key,'0')=r.key),r.key)) ORDER BY r.key)
FROM roster r GROUP BY r.id
ON CONFLICT (brand_key) DO UPDATE SET run_id=excluded.run_id,stores=excluded.stores
WHERE excluded.run_id > plum_discovered_store_rosters.run_id;
$$;

SELECT public.refresh_plum_discovered_roster(NULL);

CREATE FUNCTION public.refresh_finished_plum_roster() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.refresh_plum_discovered_roster(NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER plum_finished_roster AFTER INSERT OR UPDATE ON public.plum_ingestion_runs
FOR EACH ROW WHEN (NEW.brand_key='mooyah' AND NEW.finished_at IS NOT NULL AND NEW.rows_attempted>0)
EXECUTE FUNCTION public.refresh_finished_plum_roster();

CREATE TABLE IF NOT EXISTS recipe_catalog.purchase_store_aliases (
  brand_key text NOT NULL,
  invoice_store_id text NOT NULL,
  plum_store_key text NOT NULL,
  PRIMARY KEY (brand_key, invoice_store_id)
);

INSERT INTO recipe_catalog.purchase_store_aliases VALUES
 ('mooyah','722738867:MOOYAH WELLINGTON','332'),
 ('mooyah','722686941:MOOYAH BRISTOL RD','352'),
 ('mooyah','141250:MOOYAH 353 FORT WORTH TX','353'),
 ('mooyah','267887:MOOYAH BURGERS #356 ROCKWALL','356')
ON CONFLICT DO NOTHING;
