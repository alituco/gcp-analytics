"""Bounded Raw/Bronze queries for an observed POS-name search index.

These queries deliberately return presence, never sales or attributed revenue.
Only store-days with check_count > 0, check_count == item_check_count, and
invalid_item_count == 0 can replace previous observations. Incomplete scopes
can add valid observed identities without deleting old ones. A missing coverage
row is UNKNOWN, not an empty day. An explicit empty receipt is complete only
when its original item array/count, gross sales and net sales are all zero.

Rusty uses the Bronze canonical selection plus the complete first Plum repair
override. Later Silver repair families are detected from Raw control records:
those scopes are held rather than reading a Bronze-named view with hidden
Silver dependencies. They predate the initial trailing-year catalog today.
The source selection version must change if those adapters are extended.
"""

from datetime import date
from typing import Iterable


SOURCE_SELECTION_VERSION = "raw-bronze-observed-names-v1"
BRANDS = frozenset({"dunn_brothers", "rusty_taco"})
MAX_WINDOW_DAYS = 366
MAX_STORES = 500


def _validated_scope(brand_key, start_date, end_date, source_through_date, store_ids):
    if brand_key not in BRANDS:
        raise ValueError("Unsupported catalog brand")
    parsed = []
    for value in (start_date, end_date, source_through_date):
        if not isinstance(value, str):
            raise ValueError("Catalog dates must be YYYY-MM-DD strings")
        try:
            parsed_date = date.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("Invalid catalog date") from exc
        if parsed_date.isoformat() != value:
            raise ValueError("Catalog dates must use YYYY-MM-DD")
        parsed.append(parsed_date)
    start, end, through = parsed
    if start > end or through < end:
        raise ValueError("Invalid catalog date order")
    if (end - start).days + 1 > MAX_WINDOW_DAYS:
        raise ValueError("Catalog windows cannot exceed 366 business dates")
    # An unbounded arrival-date scan defeats partition pruning even for one
    # business date. Explicit older repairs must be issued in bounded chunks.
    if (through - start).days > 730:
        raise ValueError("Catalog source partition range cannot exceed 730 days")
    if isinstance(store_ids, (str, bytes)) or not isinstance(store_ids, Iterable):
        raise ValueError("Catalog store IDs must be an iterable of integers")
    values = list(store_ids)
    if not values or len(values) > MAX_STORES:
        raise ValueError("Choose between 1 and 500 catalog stores")
    if any(type(value) is not int or not 0 < value <= 2_147_483_647 for value in values):
        raise ValueError("Catalog store IDs must be positive integers")
    return ",".join(str(value) for value in sorted(set(values)))


def _dunn_store(alias):
    return f"""CASE WHEN TRIM(CAST({alias}.site_id AS varchar)) = '1601' THEN 160
        WHEN REGEXP_LIKE(LOWER(TRIM(CAST({alias}.site_id AS varchar))), '^new[0-9]+$')
          THEN TRY_CAST(REGEXP_EXTRACT(TRIM(CAST({alias}.site_id AS varchar)), '([0-9]+)$', 1) AS integer)
        ELSE TRY_CAST(TRIM(CAST({alias}.site_id AS varchar)) AS integer) END"""


def _dunn_source(start, end, through, stores):
    # The ordering intentionally matches buildDunnLatestSourceCtes, including
    # one Trino backslash in the source-date regular expression.
    return rf"""
ranked_checks AS (
 SELECT c.*,
 ROW_NUMBER() OVER (
  PARTITION BY c.restaurant,c.site_id,c.busi_date,c.check_num,COALESCE(c.order_num,'__NULL__')
  ORDER BY TRY_CAST(REGEXP_EXTRACT(c.source_key,'.*/(\d{{4}}-\d{{2}}-\d{{2}})/[^/]+$',1) AS date) DESC,
    COALESCE(c.closed_at,c.opened_at) DESC,c.source_key DESC
 ) AS source_rank
 FROM gcp_bronze.plum_checks_canonical c
 WHERE c.restaurant='dunn_brothers'
  AND c.dt BETWEEN '{start}' AND '{through}'
  AND c.busi_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND c.site_id IS NOT NULL AND c.check_num IS NOT NULL
  AND ({_dunn_store('c')}) IN ({stores})
), scoped_checks AS (
 SELECT ({_dunn_store('c')}) AS store_id,c.busi_date AS business_date,
  JSON_FORMAT(CAST(ARRAY[CAST(c.site_id AS varchar),CAST(c.busi_date AS varchar),
    CAST(c.check_num AS varchar),COALESCE(CAST(c.order_num AS varchar),'__NULL__')] AS JSON)) AS check_key,
  c.site_id,c.check_num,c.order_num,c.source_key,
  LOWER(TRIM(COALESCE(c.check_status,'')))='closed' AS catalog_eligible,
  LOWER(TRIM(COALESCE(c.check_status,''))) IN ('cancelled','canceled','void','voided','deleted') AS terminal_excluded,
  TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(c.check_json,'$.items'))) AS expected_item_count,
  true AS requires_item_count,
  (TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(c.check_json,'$.items')))=0
    AND TRY_CAST(c.net_sales AS bigint)=0 AND TRY_CAST(c.gross_amount AS bigint)=0) AS confirmed_empty
 FROM ranked_checks c
 WHERE c.source_rank=1
), scoped_items AS (
 SELECT c.store_id,c.business_date,c.check_key,
  TRIM(CAST(i.item_id AS varchar)) AS item_id,i.button_name AS item_name,c.catalog_eligible
 FROM gcp_bronze.plum_items_canonical i JOIN scoped_checks c
  ON i.site_id=c.site_id AND i.busi_date=c.business_date AND i.check_num=c.check_num
  AND COALESCE(i.order_num,'__NULL__')=COALESCE(c.order_num,'__NULL__')
  AND i.source_key=c.source_key
 WHERE i.restaurant='dunn_brothers'
  AND i.dt BETWEEN '{start}' AND '{through}'
  AND i.busi_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND ({_dunn_store('i')}) IN ({stores})
), blocked_days AS (
 SELECT CAST(NULL AS bigint) AS store_id,CAST(NULL AS date) AS business_date WHERE false
)""".strip()


def _rusty_recent_base(start, end, through, stores):
    """Avoid expanding the historical canonical view for modern packet dates.

    Bronze's source-selection v3 gives current packets priority from 2025-09-23
    onward, then falls back to the historical Plum source where packets do not
    exist. Its older legacy/Aloha candidates cannot win after that cutover.
    Literal arrival-partition predicates are essential for economical scans.
    """
    check_projection = """store_id,business_date,check_key,source_dataset,source_system,
 item_count,net_sales_cents,gross_sales_cents,source_s3_uri,check_status,is_deleted,is_void"""
    return rf"""
ranked_current_checks AS (
 SELECT c.*,ROW_NUMBER() OVER (
  PARTITION BY c.restaurant,c.site_id,c.busi_date,c.check_num,COALESCE(c.order_num,'__NULL__')
  ORDER BY TRY_CAST(REGEXP_EXTRACT(c.source_key,'.*/(\d{{4}}-\d{{2}}-\d{{2}})/[^/]+$',1) AS date) DESC,
   COALESCE(c.closed_at,c.opened_at) DESC,c.source_key DESC
 ) AS source_rank
 FROM gcp_bronze.plum_checks_canonical c
 WHERE c.restaurant='rusty_taco'
  AND c.dt BETWEEN '{start}' AND '{through}'
  AND c.busi_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(c.site_id AS bigint) IN ({stores}) AND c.check_num IS NOT NULL
), current_checks AS (
 SELECT LPAD(CAST(TRY_CAST(c.site_id AS bigint) AS varchar),4,'0') AS store_id,
  c.busi_date AS business_date,
  CONCAT('plum_current_packets|',LPAD(CAST(TRY_CAST(c.site_id AS bigint) AS varchar),4,'0'),
   '|',CAST(c.busi_date AS varchar),'|',COALESCE(c.check_num,''),'|',COALESCE(c.order_num,'')) AS check_key,
  'plum_current_packets' AS source_dataset,'plum' AS source_system,
  TRY(JSON_ARRAY_LENGTH(JSON_EXTRACT(c.check_json,'$.items'))) AS item_count,
  c.net_sales AS net_sales_cents,c.gross_amount AS gross_sales_cents,c.source_key AS source_s3_uri,
  c.check_status,CAST(NULL AS boolean) AS is_deleted,CAST(NULL AS boolean) AS is_void,
  c.site_id,c.check_num,c.order_num
 FROM ranked_current_checks c WHERE source_rank=1
), current_days AS (
 SELECT DISTINCT store_id,business_date FROM current_checks
), base_checks AS (
 SELECT {check_projection} FROM current_checks
 UNION ALL
 SELECT c.store_id,c.business_date,c.check_key,c.source_dataset,c.source_system,
  c.item_count,c.net_sales_cents,c.gross_sales_cents,c.source_s3_uri,c.check_status,c.is_deleted,c.is_void
 FROM gcp_bronze.rusty_checks_plum_historical_source_v2 c
 WHERE c.brand_key='rusty_taco'
  AND c.business_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(c.store_id AS bigint) IN ({stores})
  AND EXISTS (SELECT 1 FROM gcp_raw.rusty_plum_store_day_state_historical_v1 s
   WHERE TRY_CAST(s.store_id AS bigint)=TRY_CAST(c.store_id AS bigint)
    AND TRY_CAST(s.business_date AS date)=c.business_date)
  AND NOT EXISTS (SELECT 1 FROM current_days d WHERE d.store_id=c.store_id AND d.business_date=c.business_date)
), base_items AS (
 SELECT c.store_id,c.business_date,c.check_key,c.source_dataset,i.source_key AS source_s3_uri,
  CAST(i.pos_id AS varchar) AS pos_id,CAST(i.item_id AS varchar) AS item_id,i.button_name AS item_name,
  'sale' AS item_array,TRY_CAST(JSON_EXTRACT_SCALAR(i.item_json,'$.isDeleted') AS boolean) AS is_deleted
 FROM gcp_bronze.plum_items_canonical i JOIN current_checks c
  ON i.site_id=c.site_id AND i.busi_date=c.business_date AND i.check_num=c.check_num
   AND COALESCE(i.order_num,'__NULL__')=COALESCE(c.order_num,'__NULL__') AND i.source_key=c.source_s3_uri
 WHERE i.restaurant='rusty_taco'
  AND i.dt BETWEEN '{start}' AND '{through}'
  AND i.busi_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(i.site_id AS bigint) IN ({stores})
 UNION ALL
 SELECT i.store_id,i.business_date,i.check_key,i.source_dataset,i.source_s3_uri,
  i.pos_id,i.item_id,i.item_name,i.item_array,i.is_deleted
 FROM gcp_bronze.rusty_items_plum_historical_source_v2 i JOIN base_checks c
  ON i.store_id=c.store_id AND i.business_date=c.business_date AND i.check_key=c.check_key
   AND c.source_dataset='plum_historical_backfill'
 WHERE i.brand_key='rusty_taco'
  AND i.business_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(i.store_id AS bigint) IN ({stores})
)""".strip()


def _rusty_source(start, end, through, stores):
    scope = f"""c.brand_key='rusty_taco'
 AND c.business_date BETWEEN DATE '{start}' AND DATE '{end}'
 AND TRY_CAST(c.store_id AS bigint) IN ({stores})"""
    projection = """c.store_id,c.business_date,c.check_key,c.source_dataset,c.source_system,
 c.item_count,c.net_sales_cents,c.gross_sales_cents,c.source_s3_uri,
 c.check_status,c.is_deleted,c.is_void"""
    if start >= "2025-09-23":
        base = _rusty_recent_base(start, end, through, stores)
    else:
        # Explicit historical maintenance only: older Aloha and legacy Plum
        # source selection is wider and more expensive than modern packets.
        base = f"""base_checks AS (
 SELECT {projection} FROM gcp_bronze.rusty_checks_canonical_v3 c WHERE {scope}
), base_items AS (
 SELECT i.store_id,i.business_date,i.check_key,i.source_dataset,i.source_s3_uri,
  i.pos_id,i.item_id,i.item_name,i.item_array,i.is_deleted
 FROM gcp_bronze.rusty_items_canonical_v3 i
 WHERE i.brand_key='rusty_taco' AND i.business_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(i.store_id AS bigint) IN ({stores})
)"""
    return f"""
{base}, repair_checks AS (
 SELECT DISTINCT {projection}
 FROM gcp_bronze.rusty_checks_plum_historical_repair_source_v1 c
 JOIN gcp_raw.rusty_plum_store_day_state_historical_v1 s
  ON TRY_CAST(s.store_id AS bigint)=TRY_CAST(c.store_id AS bigint)
  AND TRY_CAST(s.business_date AS date)=c.business_date AND s.status='complete'
 WHERE {scope}
), repair_days AS (
 SELECT DISTINCT store_id,business_date FROM repair_checks
 WHERE LOWER(TRIM(COALESCE(check_status,''))) <> 'open'
), selected_checks AS (
 SELECT {projection},'base' AS selection_layer
 FROM base_checks c
 WHERE NOT EXISTS (
  SELECT 1 FROM repair_days r WHERE r.store_id=c.store_id AND r.business_date=c.business_date)
 UNION ALL SELECT r.*,'repair_v1' AS selection_layer FROM repair_checks r
 WHERE EXISTS (SELECT 1 FROM repair_days d WHERE d.store_id=r.store_id AND d.business_date=r.business_date)
), scoped_checks AS (
 SELECT TRY_CAST(store_id AS bigint) AS store_id,business_date,check_key,
  source_dataset,source_s3_uri,selection_layer,item_count AS expected_item_count,
  (LOWER(TRIM(COALESCE(check_status,''))) IN ('closed','auto closed')
   AND NOT COALESCE(is_deleted,false) AND NOT COALESCE(is_void,false)) AS catalog_eligible,
  (COALESCE(is_deleted,false) OR COALESCE(is_void,false)
   OR LOWER(TRIM(COALESCE(check_status,''))) IN ('cancelled','canceled','void','voided','deleted')) AS terminal_excluded,
  (source_dataset='plum_current_packets' OR source_system='aloha') AS requires_item_count,
  (item_count=0 AND net_sales_cents=0 AND gross_sales_cents=0) AS confirmed_empty
 FROM selected_checks
), candidate_items AS (
 SELECT i.store_id,i.business_date,i.check_key,i.source_dataset,i.source_s3_uri,
  i.pos_id,i.item_id,i.item_name,i.item_array,i.is_deleted,'base' AS selection_layer
 FROM base_items i
 WHERE i.business_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(i.store_id AS bigint) IN ({stores})
 UNION ALL
 SELECT i.store_id,i.business_date,i.check_key,i.source_dataset,i.source_s3_uri,
  i.pos_id,i.item_id,i.item_name,i.item_array,i.is_deleted,'repair_v1' AS selection_layer
 FROM gcp_bronze.rusty_items_plum_historical_repair_source_v1 i
 WHERE i.brand_key='rusty_taco'
  AND i.business_date BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(i.store_id AS bigint) IN ({stores})
), scoped_items AS (
 SELECT c.store_id,c.business_date,c.check_key,
  COALESCE(NULLIF(TRIM(i.pos_id),''),NULLIF(TRIM(i.item_id),'')) AS item_id,i.item_name,
  (c.catalog_eligible AND i.item_array IN ('sale','modifier') AND NOT COALESCE(i.is_deleted,false)) AS catalog_eligible
 FROM candidate_items i JOIN scoped_checks c
  ON TRY_CAST(i.store_id AS bigint)=c.store_id AND i.business_date=c.business_date
  AND i.check_key=c.check_key AND i.selection_layer=c.selection_layer
  AND i.source_dataset=c.source_dataset
  AND (i.source_dataset <> 'plum_current_packets' OR i.source_s3_uri=c.source_s3_uri)
), blocked_days AS (
 SELECT TRY_CAST(store_id AS bigint) AS store_id,TRY_CAST(business_date AS date) AS business_date
 FROM gcp_raw.rusty_plum_validation_repair_manifest_v2
 WHERE TRY_CAST(business_date AS date) BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(store_id AS bigint) IN ({stores})
 UNION
 SELECT TRY_CAST(store_id AS bigint),TRY_CAST(business_date AS date)
 FROM gcp_raw.rusty_plum_validation_repair_manifest_v3
 WHERE TRY_CAST(business_date AS date) BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(store_id AS bigint) IN ({stores})
 UNION
 SELECT TRY_CAST(store_id AS bigint),TRY_CAST(business_date AS date)
 FROM gcp_raw.rusty_aloha_check_viewer_store_day_state_v1
 WHERE TRY_CAST(business_date AS date) BETWEEN DATE '{start}' AND DATE '{end}'
  AND TRY_CAST(store_id AS bigint) IN ({stores})
)""".strip()


def _source(brand_key, start_date, end_date, source_through_date, store_ids):
    stores = _validated_scope(brand_key, start_date, end_date, source_through_date, store_ids)
    builder = _dunn_source if brand_key == "dunn_brothers" else _rusty_source
    return builder(start_date, end_date, source_through_date, stores)


def _coverage_ctes():
    return """
item_receipts AS (
 SELECT store_id,business_date,check_key,COUNT(*) AS item_rows,
  SUM(CASE WHEN catalog_eligible AND (NULLIF(TRIM(item_id),'') IS NULL
    OR NOT REGEXP_LIKE(item_id,'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
    OR NULLIF(TRIM(item_name),'') IS NULL OR LENGTH(item_name)>300 OR STRPOS(item_name,CHR(0))>0)
    THEN 1 ELSE 0 END) AS invalid_item_count
 FROM scoped_items GROUP BY 1,2,3
), coverage AS (
 SELECT c.store_id,c.business_date,COUNT(*) AS check_count,
  SUM(CASE WHEN c.terminal_excluded THEN 1 WHEN c.catalog_eligible AND
    (COALESCE(i.item_rows,0)>0 OR COALESCE(c.confirmed_empty,false))
    AND (NOT COALESCE(c.requires_item_count,true)
      OR (c.expected_item_count IS NOT NULL AND c.expected_item_count=COALESCE(i.item_rows,0)))
    THEN 1 ELSE 0 END) AS item_check_count,
  SUM(COALESCE(i.invalid_item_count,0))
    + MAX(CASE WHEN b.store_id IS NOT NULL THEN 1 ELSE 0 END) AS invalid_item_count
 FROM scoped_checks c LEFT JOIN item_receipts i
  ON i.store_id=c.store_id AND i.business_date=c.business_date AND i.check_key=c.check_key
 LEFT JOIN blocked_days b ON b.store_id=c.store_id AND b.business_date=c.business_date
 GROUP BY 1,2
)""".strip()


def build_catalog_sync_query(brand_key, start_date, end_date, source_through_date, store_ids):
    """Extract daily identities and readiness from one Athena statement snapshot."""
    source = _source(brand_key, start_date, end_date, source_through_date, store_ids)
    return f"""WITH {source},
{_coverage_ctes()}
SELECT 'coverage' AS row_type,'{brand_key}' AS brand_key,store_id,
 CAST(business_date AS varchar) AS business_date,CAST(NULL AS varchar) AS item_id,
 CAST(NULL AS varchar) AS item_name,check_count,item_check_count,invalid_item_count
FROM coverage
UNION ALL
SELECT DISTINCT 'item','{brand_key}',i.store_id,CAST(i.business_date AS varchar),i.item_id,i.item_name,
 CAST(NULL AS bigint),CAST(NULL AS bigint),CAST(NULL AS bigint)
FROM scoped_items i
WHERE i.catalog_eligible AND NULLIF(TRIM(i.item_id),'') IS NOT NULL AND NULLIF(TRIM(i.item_name),'') IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM blocked_days b WHERE b.store_id=i.store_id AND b.business_date=i.business_date)"""


def build_catalog_query(brand_key, start_date, end_date, source_through_date, store_ids):
    """Diagnostic presence-only query; publication must also validate readiness."""
    source = _source(brand_key, start_date, end_date, source_through_date, store_ids)
    return f"""WITH {source}
SELECT DISTINCT '{brand_key}' AS brand_key,i.store_id,CAST(i.business_date AS varchar) AS business_date,i.item_id,i.item_name
FROM scoped_items i
WHERE i.catalog_eligible AND NULLIF(TRIM(i.item_id),'') IS NOT NULL AND NULLIF(TRIM(i.item_name),'') IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM blocked_days b WHERE b.store_id=i.store_id AND b.business_date=i.business_date)"""


def build_catalog_readiness_query(brand_key, start_date, end_date, source_through_date, store_ids):
    """Diagnostic readiness query. Prefer the single-statement sync extraction."""
    source = _source(brand_key, start_date, end_date, source_through_date, store_ids)
    return f"""WITH {source},
{_coverage_ctes()}
SELECT '{brand_key}' AS brand_key,store_id,CAST(business_date AS varchar) AS business_date,
 check_count,item_check_count,invalid_item_count FROM coverage"""
