"""Customer projections shared by ingestion, one-time backfill and validation.

Sanitized catalog views keep their original contract. Customer fields are joined
directly from the existing Raw table by exact object path and payload SHA256.
Only aggregate validation results leave Athena.
"""

ADDRESS_FIELDS = (
    ('city', 'city'), ('delivery_instructions', 'deliveryInstructions'),
    ('name', 'name'), ('state', 'state'), ('state_name', 'stateName'),
    ('street', 'street'), ('street2', 'street2'), ('street3', 'street3'),
    ('zip', 'zip'),
)
STRUCTS = {
    'customer': ('orderCustomer', (
        ('first_name', 'firstName'), ('full_name', 'fullName'), ('last_name', 'lastName'))),
    'event_contact': ('event.contact', (('name', 'name'), ('phone', 'phone'))),
    'delivery_address': ('event.address', ADDRESS_FIELDS),
    'taxable_address': ('taxableAddress', ADDRESS_FIELDS),
}
COLUMNS = tuple(STRUCTS) + (
    'customer_provided_event_name', 'item_instructions',
    'tableware_special_instructions', 'customer_data_version',
)
RAW_TABLES = {
    'gcp_raw.rusty_ezcater_order_details_raw_v1',
    'gcp_raw.ezcater_order_details_raw_v1',
}
TARGETS = {
    'gcp_bronze.ezcater_order_snapshots_v1',
    'gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1',
}


def _present(path):
    return f"NULLIF(json_format(json_extract(payload, '{path}')), 'null') IS NOT NULL"


def projection():
    expressions = []
    for name, (path, fields) in STRUCTS.items():
        path = '$.graphql_response.data.order.' + path
        values = ', '.join(f"json_extract_scalar(payload, '{path}.{key}')" for _, key in fields)
        types = ', '.join(f'{key} varchar' for key, _ in fields)
        expressions.append(f"CASE WHEN {_present(path)} THEN CAST(ROW({values}) AS ROW({types})) END AS {name}")
    expressions += [
        "json_extract_scalar(payload, '$.graphql_response.data.order.event.customerProvidedName') AS customer_provided_event_name",
        "TRANSFORM(TRY_CAST(json_extract(payload, '$.graphql_response.data.order.catererCart.orderItems') AS ARRAY(JSON)), "
        "item -> CAST(ROW(json_extract_scalar(item, '$.uuid'), "
        "json_extract_scalar(item, '$.labelFor'), json_extract_scalar(item, '$.noteToCaterer'), "
        "json_extract_scalar(item, '$.specialInstructions')) AS ROW(item_id varchar, "
        "label_for varchar, note_to_caterer varchar, special_instructions varchar))) AS item_instructions",
        "json_extract_scalar(payload, '$.graphql_response.data.order.catererCart.tableware.specialInstructions') AS tableware_special_instructions",
        "CAST(1 AS integer) AS customer_data_version",
    ]
    return ',\n    '.join(expressions)


def source_sql(raw_table):
    if raw_table not in RAW_TABLES:
        raise ValueError('Unexpected customer Raw table')
    return f"""SELECT
    raw_path,
    payload_sha256,
    json_extract_scalar(payload, '$.source.notification_id') AS raw_notification_id,
    json_extract_scalar(payload, '$.graphql_response.data.order.uuid') AS raw_order_id,
    {projection()}
  FROM (
    SELECT "$path" AS raw_path, to_hex(sha256(to_utf8(raw_line))) AS payload_sha256,
      TRY(json_parse(raw_line)) AS payload
    FROM {raw_table}
  )
  WHERE json_extract_scalar(payload, '$.schema_version') = 'ezcater_order_details_v1'"""


def enrich_source(sql, source_table, raw_table):
    if source_table not in {
        'gcp_raw.rusty_ezcater_order_details_sanitized_v1',
        'gcp_raw.ezcater_order_details_sanitized_v1',
    }:
        raise ValueError('Unexpected sanitized source')
    marker = f'FROM {source_table} AS source'
    if sql.count(marker) != 1:
        raise ValueError('Expected exactly one source projection')
    fields = ', '.join('details.' + col for col in COLUMNS)
    enriched = f"""FROM (
      SELECT base.*, {fields}
      FROM {source_table} AS base
      LEFT JOIN ({source_sql(raw_table)}) AS details
        ON details.raw_path = base.source_order_details_s3_path
        AND details.payload_sha256 = base.source_payload_sha256
        AND details.raw_notification_id = base.notification_id
        AND details.raw_order_id = base.order_id
    ) AS source"""
    return sql.replace(marker, enriched)


def merge_sql(sql, source_table, raw_table):
    # Add columns to the SELECT, INSERT and VALUES lists of the existing merge.
    sql = sql.replace('    CAST(current_timestamp AS timestamp(3)) AS ingested_at_utc',
                      ''.join(f'    {col},\n' for col in COLUMNS) +
                      '    CAST(current_timestamp AS timestamp(3)) AS ingested_at_utc')
    sql = sql.replace('    ingested_at_utc\n',
                      ''.join(f'    {col},\n' for col in COLUMNS) + '    ingested_at_utc\n')
    sql = sql.replace('    source.ingested_at_utc\n',
                      ''.join(f'    source.{col},\n' for col in COLUMNS) + '    source.ingested_at_utc\n')
    return enrich_source(sql, source_table, raw_table)


def bootstrap_sql(sql, source_table, raw_table):
    sql = sql.replace('  CAST(current_timestamp AS timestamp(3)) AS ingested_at_utc',
                      ''.join(f'  {col},\n' for col in COLUMNS) +
                      '  CAST(current_timestamp AS timestamp(3)) AS ingested_at_utc')
    return enrich_source(sql, source_table, raw_table)


def alter_sql(target, existing=()):
    if target not in TARGETS:
        raise ValueError('Unexpected Bronze target')
    types = {name: 'struct<' + ','.join(key + ':string' for key, _ in fields) + '>'
             for name, (_, fields) in STRUCTS.items()}
    types.update(customer_provided_event_name='string',
                 item_instructions='array<struct<item_id:string,label_for:string,note_to_caterer:string,special_instructions:string>>',
                 tableware_special_instructions='string', customer_data_version='int')
    columns = [f'{name} {types[name]}' for name in COLUMNS if name not in existing]
    return f"ALTER TABLE {target} ADD COLUMNS (\n  " + ',\n  '.join(columns) + '\n)' if columns else None


def backfill_sql(target, raw_table):
    if target not in TARGETS:
        raise ValueError('Unexpected Bronze target')
    return f"""MERGE INTO {target} AS target
USING ({source_sql(raw_table)}) AS source
ON target.source_order_details_s3_path = source.raw_path
AND target.source_payload_sha256 = source.payload_sha256
AND target.notification_id = source.raw_notification_id
AND target.order_id = source.raw_order_id
WHEN MATCHED AND target.customer_data_version IS NULL THEN UPDATE SET
  """ + ',\n  '.join(f'{col} = source.{col}' for col in COLUMNS)


def validation_sql(target, raw_table, cutoff=None):
    if target not in TARGETS:
        raise ValueError('Unexpected Bronze target')
    if cutoff is not None:
        from datetime import datetime
        datetime.strptime(cutoff, '%Y-%m-%d %H:%M:%S.%f')
    comparisons = ' OR '.join(f'b.{col} IS DISTINCT FROM r.{col}' for col in COLUMNS)
    return f"""WITH expected AS ({source_sql(raw_table)})
SELECT
  count_if(r.raw_path IS NULL) AS missing_customer_source_rows,
  count_if(b.customer_data_version IS DISTINCT FROM 1) AS unpopulated_customer_rows,
  count_if(r.raw_path IS NOT NULL AND ({comparisons})) AS customer_field_mismatches,
  count(*) - count(DISTINCT ROW(b.brand_key, b.notification_id)) AS duplicate_customer_join_rows
FROM {target} b
LEFT JOIN expected r ON b.source_order_details_s3_path = r.raw_path
  AND b.source_payload_sha256 = r.payload_sha256
  AND b.notification_id = r.raw_notification_id AND b.order_id = r.raw_order_id
""" + (f"WHERE b.captured_at_utc <= TIMESTAMP '{cutoff}'" if cutoff else '')


if __name__ == '__main__':
    import argparse
    from pathlib import Path
    parser = argparse.ArgumentParser(description='Render customer-aware Bronze SQL; does not execute it.')
    parser.add_argument('operation', choices=('bootstrap', 'merge', 'alter', 'backfill', 'validate'))
    parser.add_argument('--target', choices=sorted(TARGETS), default='gcp_bronze.ezcater_order_snapshots_v1')
    parser.add_argument('--shared', action='store_true')
    args = parser.parse_args()
    prefix = 'gcp_raw.' + ('' if args.shared else 'rusty_') + 'ezcater_order_details_'
    raw, source = prefix + 'raw_v1', prefix + 'sanitized_v1'
    if args.operation in ('bootstrap', 'merge'):
        filename = '005_bootstrap_bronze.sql' if args.operation == 'bootstrap' else '006_merge_new_snapshots.sql'
        template = (Path(__file__).parent / 'sql' / filename).read_text()
        if args.shared:
            template = template.replace('gcp_raw.rusty_ezcater_', 'gcp_raw.ezcater_')
            template = template.replace('bronze/ezcater/rusty_taco/', 'bronze/ezcater/')
        template = template.replace('gcp_bronze.ezcater_order_snapshots_v1', args.target)
        print((bootstrap_sql if args.operation == 'bootstrap' else merge_sql)(template, source, raw))
    else:
        print({'alter': lambda: alter_sql(args.target), 'backfill': lambda: backfill_sql(args.target, raw),
               'validate': lambda: validation_sql(args.target, raw)}[args.operation]())
