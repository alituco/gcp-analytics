BEGIN;

-- Module availability is configured separately in Access Management. Nothing
-- here enables a brand switch, enrolls a user or selects reports for anyone.
ALTER TABLE public.brand_module_approvals DROP CONSTRAINT IF EXISTS brand_module_approvals_brand_key_check;
ALTER TABLE public.brand_module_approvals ADD CONSTRAINT brand_module_approvals_brand_key_check
  CHECK (brand_key IN ('rusty_taco','dunn_brothers','mooyah'));

CREATE TABLE IF NOT EXISTS public.mooyah_sales_reporting_stores (
  store_id bigint PRIMARY KEY REFERENCES public.stores(id) ON DELETE RESTRICT
);

-- Confirmed December 10, 2026 from the operational Corporate group in Plum.
-- Store numbers are scoped by brand. We know the current operator, without
-- assuming an acquisition date. Later ownership transfers belong to the
-- normal ownership ledger and must survive replay of this migration.
DO $$
DECLARE
  store_ids bigint[];
  placeholder bigint;
  owner_id bigint;
  organization uuid;
  business_name constant text := 'Gala - MOOYAH Corporate';
BEGIN
  SELECT array_agg(id ORDER BY id) INTO store_ids FROM public.stores
    WHERE brand_key = 'mooyah' AND store_key IN ('204','351','353','356');
  IF cardinality(store_ids) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'Expected the four reviewed MOOYAH locations in the store directory';
  END IF;
  PERFORM id FROM public.stores WHERE id = ANY(store_ids) ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.mooyah_sales_reporting_stores WHERE store_id = ANY(store_ids)) = 4 THEN
    RETURN;
  END IF;
  SELECT id INTO STRICT placeholder FROM public.franchisees
    WHERE name = 'Mooyah / Ownership Unconfirmed';
  IF EXISTS (SELECT 1 FROM public.stores WHERE id = ANY(store_ids) AND owner_franchisee_id IS DISTINCT FROM placeholder)
    OR EXISTS (SELECT 1 FROM public.store_ownership_periods WHERE store_id = ANY(store_ids) AND is_current) THEN
    RAISE EXCEPTION 'Existing ownership differs from the reviewed MOOYAH roster';
  END IF;

  -- A new business cannot inherit members from a legacy visibility group.
  INSERT INTO public.franchisees(name,is_active) VALUES(business_name,true) RETURNING id INTO owner_id;
  INSERT INTO public.access_organizations(name,legacy_franchisee_id)
    VALUES(business_name,owner_id) RETURNING id INTO organization;
  INSERT INTO public.store_ownership_periods(store_id,organization_id,is_current,evidence)
    SELECT id,organization,true,'Gala-operated restaurant confirmed against the Plum Corporate site list, 2026-12-10.'
    FROM public.stores WHERE id = ANY(store_ids);
  UPDATE public.stores SET owner_franchisee_id = owner_id,updated_at = now() WHERE id = ANY(store_ids);
  INSERT INTO public.mooyah_sales_reporting_stores(store_id) SELECT unnest(store_ids);
END $$;

COMMIT;
