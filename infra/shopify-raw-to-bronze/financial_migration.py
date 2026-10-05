"""Add four financial columns to existing orders and their existing Silver view.

Local planning needs no AWS calls. Apply requires a compatible gate-off Bronze
deployment, exact reviewed existing schemas/views, the existing writer lock,
and explicitly authorized Athena queries. IAM, schedules and table names stay
unchanged; fulfillment capture remains enabled throughout this migration.
"""
import argparse
import json
from pathlib import Path
import re

from schema import (DATABASE, ORDERS, TABLE_SCHEMAS, FINANCIAL_TABLE_SCHEMAS,
                    FINANCIAL_ORDER_COLUMNS, LOCATIONS)
from silver import SILVER, CURRENT_ORDERS, CURRENT_ITEMS, orders_select, items_select
from channel_migration import digest, view_sql, ITEMS_HASH
from fulfillment_migration import reviewed_fulfillment_view_hashes
from athena_runtime import AthenaQueries, WORKGROUP
from worker import ACCOUNT, REGION, BUCKET, Storage, WriterLock, validate_tables

FINANCIAL_VIEW_SOURCE_HASH = '7fd69d86a8e3442e59076644e629629abd17c1dd6c669e5af9cbec1d52c5f9d5'
# Add the independently reviewed Athena canonical definition after the live
# migration. A reviewed exact hash can be supplied for that readback only.
# Reviewed October 4: formatting, parentheses, explicit INNER JOIN and aliases
# only; published tenant joins and both independent history rankings match.
FINANCIAL_VIEW_CANONICAL_HASH = '7c03688f619dae79c9b20326a431cd69395ced18fba9d2d54fb18e25876a5e92'


def reviewed_financial_view_hashes(reviewed_canonical_hash=None):
    if digest(orders_select(True, True)) != FINANCIAL_VIEW_SOURCE_HASH:
        raise ValueError('Financial view source changed; review hash before migration')
    if reviewed_canonical_hash is not None and not re.fullmatch('[a-f0-9]{64}', reviewed_canonical_hash):
        raise ValueError('Expected an explicitly reviewed canonical view SHA256')
    return {FINANCIAL_VIEW_SOURCE_HASH, FINANCIAL_VIEW_CANONICAL_HASH, reviewed_canonical_hash} - {None}


def statements(table, order_view, item_view, reviewed_canonical_hash=None):
    actual = [(column['Name'], column['Type']) for column in table['StorageDescriptor']['Columns']]
    if (table.get('Parameters', {}).get('table_type') != 'ICEBERG'
            or table['StorageDescriptor']['Location'].rstrip('/') != LOCATIONS[ORDERS].rstrip('/')
            or actual not in (TABLE_SCHEMAS[ORDERS], FINANCIAL_TABLE_SCHEMAS[ORDERS])):
        raise ValueError('Unreviewed existing financial order schema/location')
    accepted_target = reviewed_financial_view_hashes(reviewed_canonical_hash)
    current_hash = digest(view_sql(order_view))
    if current_hash not in reviewed_fulfillment_view_hashes() | accepted_target:
        raise ValueError('Unreviewed existing order view; refusing financial replacement')
    if digest(view_sql(item_view)) not in {ITEMS_HASH, digest(items_select())}:
        raise ValueError('Unreviewed existing item view')
    commands = []
    if actual != FINANCIAL_TABLE_SCHEMAS[ORDERS]:
        columns = ', '.join(name + ' ' + kind for name, kind in FINANCIAL_ORDER_COLUMNS)
        commands.append(('add_financial_columns', f'ALTER TABLE {DATABASE}.{ORDERS} ADD COLUMNS ({columns})'))
    if current_hash not in accepted_target:
        commands.append(('refresh_existing_orders',
            f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ORDERS} AS {orders_select(True, True)}'))
    commands.append(('refresh_existing_items', f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ITEMS} AS {items_select()}'))
    return commands


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--allow-athena', action='store_true')
    parser.add_argument('--compatible-bronze-sha256')
    parser.add_argument('--reviewed-orders-view-sha256')
    parser.add_argument('--audit-dir', type=Path)
    args = parser.parse_args()
    if not args.apply:
        print(json.dumps(dict(apply=False, athena_queries=0, existing_table=ORDERS,
            columns=FINANCIAL_ORDER_COLUMNS, orders_view_sql=orders_select(True, True),
            source_view_sha256=FINANCIAL_VIEW_SOURCE_HASH, new_tables=0, iam_changes=0), indent=2))
        return
    if not args.allow_athena or not args.compatible_bronze_sha256 or not args.audit_dir:
        parser.error('Apply requires --allow-athena, --compatible-bronze-sha256 and --audit-dir')
    import boto3
    session = boto3.Session(region_name=REGION)
    s3, glue, athena, sts = [session.client(service) for service in ('s3', 'glue', 'athena', 'sts')]
    if sts.get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong account')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Wrong bucket region')
    function = session.client('lambda').get_function_configuration(FunctionName='gcp-shopify-raw-to-bronze')
    env = function.get('Environment', {}).get('Variables', {})
    if (function['CodeSha256'] != args.compatible_bronze_sha256 or function['LastUpdateStatus'] != 'Successful'
            or env.get('FINANCIAL_HISTORY_ENABLED', 'false').lower() != 'false'
            or env.get('FULFILLMENT_HISTORY_ENABLED', 'false').lower() != 'true'):
        raise ValueError('Deploy compatible Bronze with financial gate off and fulfillment gate on first')
    config = athena.get_work_group(WorkGroup=WORKGROUP)['WorkGroup']['Configuration']
    if (config['EngineVersion']['EffectiveEngineVersion'] != 'Athena engine version 3'
            or not config.get('ManagedQueryResultsConfiguration', {}).get('Enabled')):
        raise ValueError('Expected Athena engine 3 and managed query results')
    args.audit_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
    lock = WriterLock(Storage(s3))
    journal = []
    def record(entry):
        lock.journal(entry)
        journal.append(entry)
        (args.audit_dir / 'queries.json').write_text(json.dumps(journal, indent=2))
    class Context:
        def get_remaining_time_in_millis(self): return 600_000
    queries = AthenaQueries(athena, Context(), record)
    try:
        commands = statements(glue.get_table(DatabaseName=DATABASE, Name=ORDERS)['Table'],
            glue.get_table(DatabaseName=SILVER, Name=CURRENT_ORDERS)['Table'],
            glue.get_table(DatabaseName=SILVER, Name=CURRENT_ITEMS)['Table'], args.reviewed_orders_view_sha256)
        for label, sql in commands:
            queries.run(label, sql)
        validate_tables(glue, include_fulfillments=True, include_financials=True)
        actual_hash = digest(view_sql(glue.get_table(DatabaseName=SILVER, Name=CURRENT_ORDERS)['Table']))
        if actual_hash not in reviewed_financial_view_hashes(args.reviewed_orders_view_sha256):
            raise ValueError('Financial view readback requires independent canonical SQL review: ' + actual_hash)
        if digest(view_sql(glue.get_table(DatabaseName=SILVER, Name=CURRENT_ITEMS)['Table'])) not in {ITEMS_HASH, digest(items_select())}:
            raise ValueError('Item view verification failed')
    finally:
        if not queries.uncertain:
            lock.release()
    print(json.dumps(dict(migrated_existing_tables=True, new_tables=0, iam_changes=0,
        scanned_bytes=queries.scanned_bytes, orders_view_sha256=actual_hash)))


if __name__ == '__main__': main()
