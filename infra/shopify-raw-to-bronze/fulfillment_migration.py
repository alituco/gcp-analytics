"""Add three columns to the existing orders table and refresh its existing view.

Default prints a local plan. Apply verifies account, region, exact old definitions,
compatible gate-off Bronze deployment, and holds the existing writer lock. Never
creates tables, modifies IAM, changes schedules, or removes stored data.
"""
import argparse
import json
from pathlib import Path

from schema import DATABASE, ORDERS, SCHEMAS, TABLE_SCHEMAS, LOCATIONS
from silver import SILVER, CURRENT_ORDERS, CURRENT_ITEMS, orders_select, items_select
from athena_runtime import AthenaQueries, WORKGROUP
from worker import ACCOUNT, REGION, BUCKET, Storage, WriterLock, validate_tables
from channel_migration import digest, view_sql, NEW_HASH, ITEMS_HASH


# These hashes are reviewed source artifacts, never operator-supplied overrides.
# Athena reformats a submitted SELECT before storing ViewOriginalText. Its hash
# is added only after comparing the stored SQL with this pinned source query.
FULFILLMENT_VIEW_SOURCE_HASH = '8012a4e8eb6bad6360c19ec39f21fd0a414bffb363b579703268932b2dcabdd3'
# Reviewed October 1, 2026: only Athena formatting/implicit INNER JOIN and AS changes.
FULFILLMENT_VIEW_CANONICAL_HASH = '4d320632830cb4878eb7068bab589f536b2921cd21b0d5fea98f569499a0bf3a'


def reviewed_fulfillment_view_hashes():
    if digest(orders_select(include_fulfillments=True)) != FULFILLMENT_VIEW_SOURCE_HASH:
        raise ValueError('Fulfillment view source changed; review hashes before migration')
    return {FULFILLMENT_VIEW_SOURCE_HASH, FULFILLMENT_VIEW_CANONICAL_HASH} - {None}


def statements(table, order_view, item_view):
    actual = [(c['Name'], c['Type']) for c in table['StorageDescriptor']['Columns']]
    if (table.get('Parameters', {}).get('table_type') != 'ICEBERG'
            or table['StorageDescriptor']['Location'].rstrip('/') != LOCATIONS[ORDERS].rstrip('/')
            or actual not in (SCHEMAS[ORDERS], TABLE_SCHEMAS[ORDERS])):
        raise ValueError('Unreviewed existing order schema/location')
    old = digest(view_sql(order_view))
    updated = orders_select(include_fulfillments=True)
    accepted_updated = reviewed_fulfillment_view_hashes()
    if old not in {NEW_HASH, digest(orders_select())} | accepted_updated:
        raise ValueError('Unreviewed existing order view; refusing replacement')
    if digest(view_sql(item_view)) not in {ITEMS_HASH, digest(items_select())}:
        raise ValueError('Unreviewed existing item view')
    commands = []
    if actual != TABLE_SCHEMAS[ORDERS]:
        commands.append(('add_fulfillment_columns', f'ALTER TABLE {DATABASE}.{ORDERS} ADD COLUMNS '
            '(fulfillment_history_version int, fulfillment_captured_at timestamp, fulfillment_history_json string)'))
    if old not in accepted_updated:
        commands.append(('refresh_existing_orders', f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ORDERS} AS {updated}'))
    # Refresh the existing dependent view after its parent schema expands.
    commands.append(('refresh_existing_items', f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ITEMS} AS {items_select()}'))
    return commands


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--allow-athena', action='store_true')
    parser.add_argument('--compatible-bronze-sha256')
    parser.add_argument('--audit-dir', type=Path)
    args = parser.parse_args()
    if not args.apply:
        print(json.dumps({'apply': False, 'athena_queries': 0, 'adds_columns_to': ORDERS,
            'columns': TABLE_SCHEMAS[ORDERS][len(SCHEMAS[ORDERS]):],
            'orders_view_sql': orders_select(include_fulfillments=True),
            'new_tables': 0, 'iam_changes': 0}, indent=2))
        return
    if not args.allow_athena or not args.audit_dir or not args.compatible_bronze_sha256:
        parser.error('Apply requires --allow-athena, --compatible-bronze-sha256 and --audit-dir')
    import boto3
    session = boto3.Session(region_name=REGION)
    s3, glue, athena, sts = [session.client(name) for name in ('s3', 'glue', 'athena', 'sts')]
    if sts.get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong account')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Wrong bucket region')
    function = session.client('lambda').get_function_configuration(FunctionName='gcp-shopify-raw-to-bronze')
    if (function['CodeSha256'] != args.compatible_bronze_sha256 or function['LastUpdateStatus'] != 'Successful'
            or function.get('Environment', {}).get('Variables', {}).get('FULFILLMENT_HISTORY_ENABLED', 'false').lower() != 'false'):
        raise ValueError('Deploy compatible Bronze code with fulfillment gate off first')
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
            glue.get_table(DatabaseName=SILVER, Name=CURRENT_ITEMS)['Table'])
        for label, sql in commands:
            queries.run(label, sql)
        validate_tables(glue, include_fulfillments=True)
        if digest(view_sql(glue.get_table(DatabaseName=SILVER, Name=CURRENT_ORDERS)['Table'])) not in reviewed_fulfillment_view_hashes():
            raise ValueError('Order view verification failed')
        if digest(view_sql(glue.get_table(DatabaseName=SILVER, Name=CURRENT_ITEMS)['Table'])) not in {ITEMS_HASH, digest(items_select())}:
            raise ValueError('Item view verification failed')
    finally:
        if not queries.uncertain:
            lock.release()
    print(json.dumps({'migrated_existing_tables': True, 'new_tables': 0,
                      'iam_changes': 0, 'scanned_bytes': queries.scanned_bytes}))


if __name__ == '__main__': main()
