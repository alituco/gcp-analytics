"""Silver-equivalent selection pinned to explicit Iceberg versions.

Views cannot be time-travelled directly. Reproduce their versioned dedup contract
over the same Bronze dependencies, choosing publication metadata BEFORE data
metadata. Bronze is append-only and publishes after validating both datasets.
"""
import json
import base64
import hashlib
from model import ORDERS, ITEMS, order_schema

TABLES = {'batches': 'shopify_api_published_batches_v1',
          'orders': 'shopify_api_order_snapshots_v1',
          'items': 'shopify_api_order_item_snapshots_v1'}

# Whitespace-normalized live definitions reviewed September 25, 2026. A changed
# Silver contract requires review before using our time-travel equivalent.
VIEW_HASHES = {
    'shopify_api_orders_current_v1': 'aab02ae80db3a35ed9aeb3497b8d6dc6233badf998807ad2a74ea7ec1a3ff430',
    'shopify_api_order_items_current_v1': 'af124acf9b0e9276ffc829b7f81ac15ad9564c68f463a74300fbf9b882ddcc47',
}
# Additive channel projection only: ranking, publication and item joins are
# unchanged. View compatibility is separate from the pinned source schema check.
CHANNEL_ORDER_VIEW_HASH = '4ad221c3ba42d073571802a700f906b12f579ec236a93dd85ab77af7caf22186'
# Reviewed additive independent fulfillment projection. Athena may canonicalize
# CREATE VIEW SQL; verify live Glue originalSql before enabling after migration.
FULFILLMENT_ORDER_VIEW_HASH = '8012a4e8eb6bad6360c19ec39f21fd0a414bffb363b579703268932b2dcabdd3'
# Live Athena-normalized definition reviewed October 1: identical published-only
# business winner and independent latest-complete history join (fixture tested).
FULFILLMENT_CANONICAL_ORDER_VIEW_HASH = '4d320632830cb4878eb7068bab589f536b2921cd21b0d5fea98f569499a0bf3a'
FINANCIAL_ORDER_VIEW_HASH = '7fd69d86a8e3442e59076644e629629abd17c1dd6c669e5af9cbec1d52c5f9d5'
FINANCIAL_ONLY_ORDER_VIEW_HASH = '037c32b041dca56c08a45c6dc539f060ccc623d0deeffab9bd2318393d44b0d7'
# Independently reviewed live Athena rewrite, October 4, 2026. Only formatting,
# parentheses, explicit INNER JOIN and implicit AS differ from generated SQL.
FINANCIAL_CANONICAL_ORDER_VIEW_HASH = '7c03688f619dae79c9b20326a431cd69395ced18fba9d2d54fb18e25876a5e92'
GENERATED_ITEM_VIEW_HASH = '722401e926fd842f28387622bd35b21809cf7ed03025784b53b5704ba5064619'


def verify_views(glue):
    for name, expected in VIEW_HASHES.items():
        table = glue.get_table(DatabaseName='gcp_silver',Name=name)['Table']
        value = table.get('ViewOriginalText','')
        if table.get('TableType') != 'VIRTUAL_VIEW' or not value.startswith('/* Presto View: '):
            raise ValueError('Silver view contract changed')
        sql = json.loads(base64.b64decode(value[16:-3]))['originalSql']
        actual = hashlib.sha256(' '.join(sql.split()).encode()).hexdigest()
        accepted = {expected}
        if name == 'shopify_api_orders_current_v1':
            accepted.update((CHANNEL_ORDER_VIEW_HASH,FULFILLMENT_ORDER_VIEW_HASH,
                             FULFILLMENT_CANONICAL_ORDER_VIEW_HASH,FINANCIAL_ORDER_VIEW_HASH,
                             FINANCIAL_ONLY_ORDER_VIEW_HASH,FINANCIAL_CANONICAL_ORDER_VIEW_HASH))
        else:
            accepted.add(GENERATED_ITEM_VIEW_HASH)
        if actual not in accepted:
            raise ValueError('Silver view definition changed; review required')


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def pin(glue, s3, fulfillment_enabled=False, financial_enabled=False):
    result = {}
    for kind, name in TABLES.items():
        table = glue.get_table(DatabaseName='gcp_bronze', Name=name)['Table']
        params = table['Parameters']
        if params.get('table_type') != 'ICEBERG':
            raise ValueError('Source is not Iceberg')
        path = params['metadata_location']
        prefix = 's3://gcp-lake-dev/bronze/shopify/api/' + name.removeprefix('shopify_api_') + '/'
        if not path.startswith(prefix):
            raise ValueError('Unexpected source metadata location')
        bucket, key = path[5:].split('/', 1)
        response = s3.get_object(Bucket=bucket, Key=key)
        if response['ContentLength'] > 10_000_000:
            raise ValueError('Metadata size limit')
        metadata = json.loads(response['Body'].read())
        version = int(metadata['current-snapshot-id'])
        if version <= 0:
            raise ValueError('Source has no committed snapshot')
        if kind == 'orders':
            snapshots = {snapshot['snapshot-id']: snapshot for snapshot in metadata.get('snapshots', [])}
            schema_id = snapshots.get(version, {}).get('schema-id')
            schemas = {schema['schema-id']: schema for schema in metadata.get('schemas', [])}
            fields = {field['name']:field['type'] for field in schemas.get(schema_id, {}).get('fields', [])}
            channels = {'source_name':'string', 'sales_channel':'string'}
            if schema_id is None or any(fields.get(name) != datatype for name, datatype in channels.items()):
                raise ValueError('SourceMetadataSnapshotSchemaNotReady: publish channel-enriched Bronze before serving')
            required = {'fulfillment_history_version':'int', 'fulfillment_captured_at':'timestamp',
                        'fulfillment_history_json':'string'}
            if fulfillment_enabled and any(fields.get(name) != datatype for name, datatype in required.items()):
                # ALTER TABLE evolves the current schema without necessarily
                # creating a data snapshot. Time travel still uses that snapshot's
                # older schema until the first enriched Bronze write commits.
                raise ValueError('FulfillmentSnapshotSchemaNotReady: publish the Bronze pilot before enabling serving')
            financial = {'financial_history_version':'int', 'financial_order_updated_at':'timestamp',
                         'financial_captured_at':'timestamp', 'financial_history_json':'string'}
            if financial_enabled and any(fields.get(name) != datatype for name, datatype in financial.items()):
                raise ValueError('FinancialSnapshotSchemaNotReady: publish the Bronze pilot before enabling serving')
        result[kind] = version
    return result


def table(kind, versions):
    return f"gcp_bronze.{TABLES[kind]} FOR VERSION AS OF {int(versions[kind])}"


def inventory_sql(versions, brand, shop):
    return f"""SELECT source_batch_id, source_manifest_key, source_manifest_hash,
        CAST(published_at AS varchar) AS published_at, CAST(order_count AS varchar) AS order_count,
        CAST(line_item_count AS varchar) AS line_item_count
      FROM {table('batches', versions)}
      WHERE brand_id={literal(brand)} AND shop_domain={literal(shop)}
        AND source_system='shopify_api' ORDER BY source_batch_id"""


def financial_publications_sql(versions, brand, shop):
    """Only enriched publications need replay when the independent gate turns on."""
    return f"""SELECT source_batch_id FROM {table('batches', versions)}
      WHERE brand_id={literal(brand)} AND shop_domain={literal(shop)}
        AND source_system='shopify_api'
        AND transform_version IN ('shopify-api-bronze-athena-v4-financial',
          'shopify-api-bronze-athena-v4-financial-fulfillments')
      ORDER BY source_batch_id"""


def financial_publications(rows, current):
    result = set()
    for row in rows:
        key = row.get('source_batch_id')
        if not key or key not in current or key in result:
            raise ValueError('Invalid financial publication scope')
        result.add(key)
    return result


def inventory(rows):
    result = {}
    for row in rows:
        key = row['source_batch_id']
        if not key or key in result or not row['source_manifest_hash']:
            raise ValueError('Invalid publication inventory')
        if int(row['order_count']) < 0 or int(row['line_item_count']) < 0:
            raise ValueError('Invalid publication counts')
        result[key] = {n: row[n] for n in ('source_manifest_key', 'source_manifest_hash', 'published_at',
                                          'order_count', 'line_item_count')}
    return result


def pending_batches(previous, current):
    for key, value in previous.items():
        if current.get(key) != value:
            raise ValueError('Publication removed or mutated; operator review required')
    return sorted(set(current) - set(previous))


def payload(alias, schema):
    # A map, not ROW-to-JSON: field names are stable across engine settings.
    names = ','.join(literal(n) for n, _ in schema)
    values = ','.join(f'CAST({alias}.{n} AS varchar)' for n, _ in schema)
    return f'json_format(CAST(map(ARRAY[{names}], ARRAY[{values}]) AS JSON))'


def extract_sql(versions, brand, shop, batches, fulfillment_enabled=False, financial_enabled=False):
    if not batches or len(batches) > 1000:
        raise ValueError('Expected 1–1000 pending batches')
    batch_list = ','.join(literal(x) for x in batches)
    tenant = f"brand_id={literal(brand)} AND shop_domain={literal(shop)}"
    extra_ctes, extra_projection, extra_join, extra_control = '', '', '', ''
    if fulfillment_enabled:
        extra_ctes = """fulfillment_ranked AS (
          SELECT f.*, row_number() OVER (PARTITION BY f.brand_id,f.shop_domain,f.order_id
            ORDER BY f.fulfillment_captured_at DESC NULLS LAST,f.updated_at DESC NULLS LAST,
                     f.ingested_at DESC NULLS LAST,f.order_snapshot_id DESC) AS fulfillment_rank
          FROM source_orders f JOIN publications p ON f.source_batch_id=p.source_batch_id
            AND f.source_manifest_key=p.source_manifest_key
          JOIN affected a ON a.order_id=f.order_id
          WHERE f.fulfillment_history_version=1 AND f.fulfillment_captured_at IS NOT NULL
            AND f.fulfillment_history_json IS NOT NULL
        ), """
        extra_projection = """, f.fulfillment_history_version,f.fulfillment_captured_at,
          f.fulfillment_history_json AS fulfillment_history"""
        extra_join = """LEFT JOIN fulfillment_ranked f ON o.brand_id=f.brand_id
          AND o.shop_domain=f.shop_domain AND o.order_id=f.order_id AND f.fulfillment_rank=1"""
        extra_control = """UNION ALL
          SELECT 'fulfillment_captures' AS entity,
            (SELECT coalesce(sum(order_count),0) FROM pending_publications
             WHERE transform_version IN ('shopify-api-bronze-athena-v3-fulfillments',
               'shopify-api-bronze-athena-v4-financial-fulfillments')) AS expected,
            count_if(p.transform_version IN ('shopify-api-bronze-athena-v3-fulfillments',
                      'shopify-api-bronze-athena-v4-financial-fulfillments')
                     AND o.fulfillment_history_version=1 AND o.fulfillment_captured_at IS NOT NULL
                     AND o.fulfillment_history_json IS NOT NULL) AS actual
          FROM source_orders o JOIN pending_publications p
            ON o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key"""
    if financial_enabled:
        extra_ctes += """financial_ranked AS (
          SELECT g.*, row_number() OVER (PARTITION BY g.brand_id,g.shop_domain,g.order_id
            ORDER BY g.financial_order_updated_at DESC NULLS LAST,
                     g.financial_captured_at DESC NULLS LAST,g.ingested_at DESC NULLS LAST,
                     g.order_snapshot_id DESC) AS financial_rank
          FROM source_orders g JOIN publications p ON g.source_batch_id=p.source_batch_id
            AND g.source_manifest_key=p.source_manifest_key
          JOIN affected a ON a.order_id=g.order_id
          WHERE g.financial_history_version=1 AND g.financial_order_updated_at IS NOT NULL
            AND g.financial_captured_at IS NOT NULL AND g.financial_history_json IS NOT NULL
        ), """
        extra_projection += """, g.financial_history_version,g.financial_order_updated_at,
          g.financial_captured_at,g.financial_history_json AS financial_history,
          CAST(NULL AS date) AS financial_first_event_date,
          CAST(NULL AS date) AS financial_last_event_date"""
        extra_join += """ LEFT JOIN financial_ranked g ON o.brand_id=g.brand_id
          AND o.shop_domain=g.shop_domain AND o.order_id=g.order_id AND g.financial_rank=1"""
        extra_control += """ UNION ALL
          SELECT 'financial_captures' AS entity,
            (SELECT coalesce(sum(order_count),0) FROM pending_publications
             WHERE transform_version IN ('shopify-api-bronze-athena-v4-financial',
               'shopify-api-bronze-athena-v4-financial-fulfillments')) AS expected,
            count_if(p.transform_version IN ('shopify-api-bronze-athena-v4-financial',
                      'shopify-api-bronze-athena-v4-financial-fulfillments')
                     AND o.financial_history_version=1 AND o.financial_order_updated_at IS NOT NULL
                     AND o.financial_captured_at IS NOT NULL AND o.financial_history_json IS NOT NULL) AS actual
          FROM source_orders o JOIN pending_publications p
            ON o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key"""
    base_projection = ','.join('o.' + n for n, _ in ORDERS if n != 'order_date')
    return f"""WITH publications AS (
        SELECT * FROM {table('batches', versions)} WHERE {tenant} AND source_system='shopify_api'
      ), source_orders AS (
        SELECT * FROM {table('orders', versions)} WHERE {tenant} AND source_system='shopify_api'
      ), affected AS (
        SELECT DISTINCT o.order_id FROM source_orders o JOIN publications p
          ON o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key
        WHERE p.source_batch_id IN ({batch_list})
      ), ranked AS (
        SELECT o.*, row_number() OVER (PARTITION BY o.brand_id,o.shop_domain,o.order_id
          ORDER BY o.updated_at DESC NULLS LAST, o.captured_at DESC NULLS LAST,
                   o.ingested_at DESC NULLS LAST, o.order_snapshot_id DESC) AS snapshot_rank
        FROM source_orders o JOIN publications p ON o.source_batch_id=p.source_batch_id
          AND o.source_manifest_key=p.source_manifest_key
        JOIN affected a ON a.order_id=o.order_id
      ), {extra_ctes}base_orders AS (
        SELECT {base_projection}, CAST(at_timezone(with_timezone(o.created_at,'UTC'),'America/Chicago') AS date) AS order_date,
          CAST(NULL AS varchar) AS order_tags,
          o.order_snapshot_id AS source_metadata_snapshot_id,
          o.captured_at AS source_metadata_captured_at
        FROM ranked o WHERE o.snapshot_rank=1
      ), orders AS (
        SELECT o.* {extra_projection} FROM base_orders o {extra_join}
      ), items AS (
        SELECT i.*, o.order_date FROM {table('items', versions)} i JOIN base_orders o
          ON i.brand_id=o.brand_id AND i.shop_domain=o.shop_domain AND i.order_id=o.order_id
          AND i.order_snapshot_id=o.order_snapshot_id AND i.source_batch_id=o.source_batch_id
          AND i.source_manifest_key=o.source_manifest_key
      ), pending_publications AS (
        SELECT * FROM publications WHERE source_batch_id IN ({batch_list})
      ), counts AS (
        SELECT 'orders' AS entity, (SELECT coalesce(sum(order_count),0) FROM pending_publications) AS expected,
          count(*) AS actual FROM source_orders o JOIN pending_publications p
          ON o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key
        UNION ALL
        SELECT 'items' AS entity, (SELECT coalesce(sum(line_item_count),0) FROM pending_publications) AS expected,
          count(*) AS actual FROM {table('items', versions)} i JOIN pending_publications p
          ON i.brand_id=p.brand_id AND i.shop_domain=p.shop_domain
          AND i.source_batch_id=p.source_batch_id AND i.source_manifest_key=p.source_manifest_key
        {extra_control}
      )
      SELECT 'order' AS kind, {payload('o', order_schema(fulfillment_enabled, financial_enabled))} AS payload FROM orders o
      UNION ALL SELECT 'item' AS kind, {payload('i', ITEMS)} AS payload FROM items i
      UNION ALL SELECT 'control' AS kind,
        json_format(CAST(map(ARRAY['entity','expected','actual'],
          ARRAY[entity,CAST(expected AS varchar),CAST(actual AS varchar)]) AS JSON)) FROM counts"""
