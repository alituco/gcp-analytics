-- Run after 0100 inside the sales:history --register-stores transaction.
-- These labels describe the restaurant at the review date. They do not
-- establish legal ownership, grant store access or assign past sales to anyone.
CREATE TABLE sales_history.par_store_profiles (
  store_number text PRIMARY KEY REFERENCES sales_history.par_store_map(store_number),
  store_id bigint UNIQUE NOT NULL REFERENCES sales_history.par_store_map(store_id),
  operating_status text NOT NULL CHECK (operating_status IN ('active','temporarily_closed','permanently_closed')),
  operator_label text NOT NULL CHECK (btrim(operator_label)<>''),
  operator_evidence text NOT NULL,
  status_evidence text NOT NULL,
  reviewed_on date NOT NULL
);
REVOKE ALL ON sales_history.par_store_profiles FROM PUBLIC;

CREATE TEMP TABLE reviewed_par_stores (
  store_number text PRIMARY KEY,
  store_name text NOT NULL,
  operating_status text NOT NULL,
  operator_label text NOT NULL
) ON COMMIT DROP;

-- Use the scorecard's operator spelling, including Valencia. The two
-- Kullman restaurants have separate legal entities. No accounts are merged.
INSERT INTO pg_temp.reviewed_par_stores VALUES
  ('145','Billings','active','Mike Martinez'),
  ('164','Texarkana','active','Kim Sellers'),
  ('165','Metairie','active','Kaleb & Khai Duong'),
  ('201','Round Rock','active','Jeff Kullman'),
  ('227','Skillman','temporarily_closed','Magnolia Burgers Inc.'),
  ('240','Tiverton','active','BD Patel'),
  ('243','College Station','active','TJ & Church Singh'),
  ('248','Old Tappan','active','Keith Kaminskas'),
  ('250','Austin','active','Jeff Kullman'),
  ('277','Houma','permanently_closed','Khai & Kaleb Duong'),
  ('298','Abilene','active','Casye & Thomas Fowler'),
  ('325','Valencia, CA','active','Sam Aishuoa');

DO $$
DECLARE
  placeholder bigint;
BEGIN
  SELECT id INTO STRICT placeholder FROM public.franchisees
    WHERE name='Mooyah / Ownership Unconfirmed' AND NOT is_active FOR SHARE;
  IF EXISTS (SELECT FROM public.users WHERE franchisee_id=placeholder)
    OR EXISTS (SELECT FROM public.access_organizations WHERE legacy_franchisee_id=placeholder)
    OR EXISTS (SELECT FROM public.franchisee_store_access WHERE franchisee_id=placeholder)
  THEN RAISE EXCEPTION 'Ownership placeholder has live associations'; END IF;

  IF EXISTS (SELECT FROM public.stores s JOIN pg_temp.reviewed_par_stores r
               ON ltrim(s.store_key,'0')=r.store_number WHERE s.brand_key='mooyah')
    OR EXISTS (SELECT FROM public.mooyah_plum_franchisees f JOIN pg_temp.reviewed_par_stores r
               ON ltrim(f.store_key,'0')=r.store_number)
    OR EXISTS (SELECT FROM public.plum_ingestion_runs i
               CROSS JOIN LATERAL jsonb_array_elements(i.failed_rows) issue
               JOIN pg_temp.reviewed_par_stores r ON issue->>'storeKey'=r.store_number
               WHERE i.brand_key='mooyah' AND i.status IN ('partial','succeeded')
                 AND issue->>'reason' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}:( site [0-9]+:|missing_row$)')
  THEN RAISE EXCEPTION 'A restaurant already exists or is eligible for Plum reporting'; END IF;

  IF (SELECT count(*) FROM sales_history.par_review WHERE disposition='unmapped')<>5911
    OR (SELECT count(*) FROM sales_history.par_review d
        JOIN pg_temp.reviewed_par_stores r USING (store_number,store_name)
        WHERE d.disposition='unmapped' AND d.par_location_code='0'||r.store_number)<>5911
    OR (SELECT count(DISTINCT store_number) FROM sales_history.par_review WHERE disposition='unmapped')<>12
  THEN RAISE EXCEPTION 'PAR history no longer matches the reviewed locations'; END IF;

  -- Required compatibility owner only. No ownership period, invoice setting,
  -- report enrollment, comp designation or user assignment is inferred.
  INSERT INTO public.stores(brand_key,store_key,display_name,owner_franchisee_id,is_active,comp)
  SELECT 'mooyah',store_number,store_name,placeholder,operating_status='active',false
  FROM pg_temp.reviewed_par_stores ORDER BY store_number;
END $$;

INSERT INTO sales_history.par_store_map(store_number,store_id,valid_from,valid_through)
SELECT r.store_number,s.id,min(d.business_date),max(d.business_date)
FROM pg_temp.reviewed_par_stores r JOIN sales_history.par_daily d USING (store_number)
JOIN public.stores s ON s.brand_key='mooyah' AND s.store_key=r.store_number
GROUP BY r.store_number,s.id;

INSERT INTO sales_history.par_store_profiles
  (store_number,store_id,operating_status,operator_label,operator_evidence,status_evidence,reviewed_on)
SELECT r.store_number,m.store_id,r.operating_status,r.operator_label,
  CASE r.store_number
    WHEN '227' THEN 'Historical franchisee, MOOYAH 2026 FDD Exhibit C-1, Jan 4, 2026'
    WHEN '277' THEN 'Former franchisees, MOOYAH 2026 FDD Exhibit C-2, FY ended Jan 4, 2026'
    WHEN '201' THEN 'Dec 6, 2026 weekly scorecard, Kullman. First name from 2026 FDD, Kully Two LLC'
    WHEN '250' THEN 'Dec 6, 2026 weekly scorecard, Kullman. First name from 2026 FDD, KK’s 4 Girls LLC'
    ELSE 'MOOYAH weekly scorecard, Dec 6, 2026, operator column' END,
  CASE r.store_number
    WHEN '227' THEN 'MOOYAH Skillman location page, last PAR sales Aug 3, 2026'
    WHEN '277' THEN 'DoorDash store 26218199 and MOOYAH 2026 FDD Exhibit C-2, last PAR sales Jan 1, 2026'
    ELSE 'Positive PAR sales Dec 4–10, 2026 and Dec 11 partial report' END,
  DATE '2026-12-16'
FROM pg_temp.reviewed_par_stores r JOIN sales_history.par_store_map m USING (store_number);

-- Join this by brand and internal ID when a report needs operator labels.
-- Existing locations without a reviewed profile retain unknown metadata.
CREATE VIEW sales_history.store_directory WITH (security_invoker=true) AS
SELECT s.brand_key,s.id AS store_id,s.store_key,s.display_name,s.is_active,
       p.operating_status,p.operator_label,p.operator_evidence,p.status_evidence,p.reviewed_on
FROM public.stores s
LEFT JOIN sales_history.par_store_profiles p ON s.brand_key='mooyah'
 AND p.store_id=s.id AND p.store_number=ltrim(s.store_key,'0')
WHERE s.brand_key IN ('mooyah','dunn_brothers','rusty_taco');
REVOKE ALL ON sales_history.store_directory FROM PUBLIC;
