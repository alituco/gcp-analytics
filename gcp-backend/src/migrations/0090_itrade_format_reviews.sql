BEGIN;
-- The supplier key contains pack and identity evidence, never a store or a price.
CREATE FUNCTION recipe_catalog.itrade_format_key(supplier text, sku text, pack text, billing text, raw jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT md5(jsonb_build_array(supplier,sku,upper(regexp_replace(coalesce(pack,''),'[[:space:]]','','g')),upper(trim(billing)),
  trim(raw->>'Pack Quantity'),trim(raw->>'Pack Size'),upper(trim(raw->>'Pack UOM')),
  trim(raw->>'DC Product UPC'),trim(raw->>'DC Product MPN'),trim(coalesce(nullif(raw->>'UPC',''),raw->>'Master UPC')),
  CASE WHEN coalesce(nullif(trim(raw->>'DC Product UPC'),'UNKNOWN'),'')='' AND coalesce(nullif(trim(raw->>'DC Product MPN'),'UNKNOWN'),'')=''
       THEN upper(trim(coalesce(raw->>'DC Product Desc',raw->>'DC Prod Desc',raw->>'Product Desc'))) END)::text)
$$;

CREATE TABLE recipe_catalog.itrade_formats (
  brand_key text NOT NULL,
  product_id uuid NOT NULL,
  format_key text NOT NULL,
  basis text NOT NULL CHECK (basis IN ('native','cases','items','split_cases','weighed_cases')),
  units_per_case integer CHECK (units_per_case BETWEEN 1 AND 100000),
  weight_per_unit numeric,
  cost_pack text,
  reviewed_by integer REFERENCES public.users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key,product_id,format_key),
  FOREIGN KEY (brand_key,product_id) REFERENCES recipe_catalog.products(brand_key,id),
  CHECK (basis='native' OR (units_per_case IS NOT NULL AND cost_pack IS NOT NULL)),
  CHECK (basis<>'weighed_cases' OR (weight_per_unit IS NOT NULL AND weight_per_unit>0))
);
CREATE FUNCTION recipe_catalog.itrade_case_quantity(basis text, units integer, source_qty numeric, spend numeric, price numeric, source_weight text, weight_per_unit numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE WHEN source_qty>0 AND spend>0 AND price>0 AND units>0 THEN CASE
   WHEN basis='items' AND trunc(source_qty)=source_qty AND abs(source_qty*price-spend)<=0.021 THEN source_qty/units
   WHEN basis IN ('cases','split_cases','weighed_cases') AND round(source_qty*units)>0
     AND abs(round(source_qty*units)/units-source_qty)<=0.0051
     AND abs(round(source_qty*units)/units*price-spend)<=0.021
     AND (basis<>'split_cases' OR source_qty<1)
     AND (basis<>'weighed_cases' OR CASE WHEN source_weight ~ '^[0-9]+([.][0-9]+)?$'
         THEN abs(source_weight::numeric-round(source_qty*units)*weight_per_unit)<=0.01 ELSE false END)
     THEN round(source_qty*units)/units END END
$$;

-- Carry forward only consistent, previously reviewed packs. A historical split
-- alone does not establish how an integer quantity was billed.
WITH evidence AS (
  SELECT p.brand_key,p.id,recipe_catalog.itrade_format_key(coalesce(o.supplier,o.dc),o.sku,coalesce(o.pack_key,o.pack),o.order_uom,o.raw_data) k,
         r.pack,r.units_per_case,r.units,o.cases,o.spend,o.reported_case_price AS price,o.raw_data->>'Total Weight' AS weight
  FROM recipe_catalog.products p CROSS JOIN LATERAL jsonb_to_recordset(p.source_data->'reviewedCasePurchases')
    r(id uuid,source_hash text,pack text,units_per_case integer,units numeric)
  JOIN recipe_catalog.purchase_observations o ON o.id=r.id AND o.product_id=p.id AND o.brand_key=p.brand_key
  WHERE md5(o.raw_data::text)=r.source_hash AND r.units>0 AND r.units_per_case>0
), grouped AS (
  SELECT brand_key,id,k,min(pack) pack,min(units_per_case) n,
    CASE WHEN bool_and(coalesce(weight ~ '^[0-9]+([.][0-9]+)?$',false)) AND min(CASE WHEN weight ~ '^[0-9]+([.][0-9]+)?$' THEN weight::numeric/units END)>0
      AND max(CASE WHEN weight ~ '^[0-9]+([.][0-9]+)?$' THEN weight::numeric/units END)=min(CASE WHEN weight ~ '^[0-9]+([.][0-9]+)?$' THEN weight::numeric/units END)
      THEN min(CASE WHEN weight ~ '^[0-9]+([.][0-9]+)?$' THEN weight::numeric/units END) END w,
    bool_and(cases<1) fractional
  FROM evidence GROUP BY brand_key,id,k HAVING count(distinct pack)=1 AND count(distinct units_per_case)=1
    AND bool_and(coalesce(abs(recipe_catalog.itrade_case_quantity('cases',units_per_case,cases,spend,price,weight,NULL)-units/units_per_case)<0.0000001,false))
)
INSERT INTO recipe_catalog.itrade_formats(brand_key,product_id,format_key,basis,units_per_case,weight_per_unit,cost_pack)
SELECT brand_key,id,k,CASE WHEN w IS NULL THEN 'split_cases' ELSE 'weighed_cases' END,n,w,pack FROM grouped WHERE fractional OR w IS NOT NULL;

-- Preserve case formats already accepted for linked products at migration time.
INSERT INTO recipe_catalog.itrade_formats(brand_key,product_id,format_key,basis)
SELECT DISTINCT o.brand_key,o.product_id,
  recipe_catalog.itrade_format_key(coalesce(o.supplier,o.dc),o.sku,coalesce(o.pack_key,o.pack),o.order_uom,o.raw_data),'native'
FROM recipe_catalog.purchase_observations o
JOIN recipe_catalog.purchase_imports i ON i.id=o.import_id AND i.brand_key=o.brand_key AND i.status='active'
WHERE o.brand_key='mooyah' AND o.status='eligible' AND EXISTS (
  SELECT 1 FROM recipe_catalog.ingredient_products l WHERE l.product_id=o.product_id AND l.brand_key=o.brand_key
    AND l.mapping_status IN ('accepted','source_match')
) ON CONFLICT DO NOTHING;

CREATE VIEW recipe_catalog.itrade_format_prices AS
 SELECT o.id,o.brand_key,f.basis,f.cost_pack AS pack,
   recipe_catalog.itrade_case_quantity(f.basis,f.units_per_case,o.cases,o.spend,o.reported_case_price,o.raw_data->>'Total Weight',f.weight_per_unit) AS cases
 FROM (SELECT DISTINCT brand_key,product_id FROM recipe_catalog.itrade_formats) managed
 JOIN recipe_catalog.purchase_observations o USING(brand_key,product_id)
 LEFT JOIN recipe_catalog.itrade_formats f ON f.brand_key=o.brand_key AND f.product_id=o.product_id
   AND f.format_key=recipe_catalog.itrade_format_key(coalesce(o.supplier,o.dc),o.sku,coalesce(o.pack_key,o.pack),o.order_uom,o.raw_data)
 WHERE o.cases>0 AND o.spend>0 AND (f.basis IS DISTINCT FROM 'native') AND (f.basis IS NOT NULL OR o.status='eligible');
COMMIT;
