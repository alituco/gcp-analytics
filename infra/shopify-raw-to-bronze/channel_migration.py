"""Additive channel migration. Default is read-only planning, never Athena SQL.

Apply requires separate Athena approval, paused Bronze schedule, a deployed
compatible serving ZIP hash, and the existing shared Bronze writer lock.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
from schema import DATABASE, ORDERS, SCHEMAS, LOCATIONS
from silver import SILVER, CURRENT_ORDERS, CURRENT_ITEMS, items_select
from worker import ACCOUNT, REGION, Storage, WriterLock, validate_tables
from athena_runtime import AthenaQueries

OLD_HASH = 'aab02ae80db3a35ed9aeb3497b8d6dc6233badf998807ad2a74ea7ec1a3ff430'
NEW_HASH = '4ad221c3ba42d073571802a700f906b12f579ec236a93dd85ab77af7caf22186'
ITEMS_HASH = 'af124acf9b0e9276ffc829b7f81ac15ad9564c68f463a74300fbf9b882ddcc47'
CHANNELS = [('source_name','string'), ('sales_channel','string')]


def digest(sql):
    return hashlib.sha256(' '.join(sql.split()).encode()).hexdigest()


def view_sql(table):
    text = table.get('ViewOriginalText','')
    if table.get('TableType') != 'VIRTUAL_VIEW' or not text.startswith('/* Presto View: '):
        raise ValueError('Expected reviewed Athena view')
    return json.loads(base64.b64decode(text[16:-3]))['originalSql']


def upgraded_view(sql):
    current = digest(sql)
    if current == NEW_HASH:
        return sql
    if current != OLD_HASH:
        raise ValueError('Unreviewed Silver definition; refusing changes')
    # Only expand the output projection; never modify winner selection.
    sql = ' '.join(sql.split()).replace(', refunded_amount , CAST(',
        ', refunded_amount , source_name , sales_channel , CAST(')
    if digest(sql) != NEW_HASH:
        raise ValueError('Unexpected channel projection')
    return sql


def statements(table, order_view, item_view):
    expected = SCHEMAS[ORDERS]
    actual = [(c['Name'],c['Type']) for c in table['StorageDescriptor']['Columns']]
    if (table.get('Parameters',{}).get('table_type') != 'ICEBERG'
            or table['StorageDescriptor']['Location'].rstrip('/') != LOCATIONS[ORDERS].rstrip('/')
            or actual not in (expected, expected[:-2])):
        raise ValueError('Unexpected Bronze schema or location')
    old = view_sql(order_view)
    updated = upgraded_view(old)
    if digest(view_sql(item_view)) != ITEMS_HASH:
        raise ValueError('Unreviewed item view')
    commands = []
    if actual != expected:
        commands.append(('add_channel_columns', f'ALTER TABLE {DATABASE}.{ORDERS} ADD COLUMNS (source_name string, sales_channel string)'))
    if digest(old) != NEW_HASH:
        commands.append(('project_channels', f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ORDERS} AS {updated}'))
    # Refresh the dependent view even after a partially completed migration.
    commands.append(('refresh_items', f'CREATE OR REPLACE VIEW {SILVER}.{CURRENT_ITEMS} AS {items_select()}'))
    return commands


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true')
    p.add_argument('--allow-athena', action='store_true')
    p.add_argument('--compatible-serving-sha256')
    p.add_argument('--audit-dir', type=Path)
    args = p.parse_args()
    if args.apply and not (args.allow_athena and args.compatible_serving_sha256 and args.audit_dir):
        p.error('Apply requires --allow-athena, --compatible-serving-sha256 and --audit-dir')
    import boto3
    s = boto3.Session(region_name=REGION)
    if s.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong AWS account')
    glue = s.client('glue')
    commands = statements(glue.get_table(DatabaseName=DATABASE,Name=ORDERS)['Table'],
        glue.get_table(DatabaseName=SILVER,Name=CURRENT_ORDERS)['Table'],
        glue.get_table(DatabaseName=SILVER,Name=CURRENT_ITEMS)['Table'])
    if not args.apply:
        print(json.dumps({'apply':False,'athena_queries':0,'planned_statements':commands},indent=2))
        return
    schedule = s.client('scheduler').get_schedule(Name='gcp-shopify-raw-to-bronze-daily',GroupName='default')
    if schedule['State'] != 'DISABLED':
        raise ValueError('Pause Bronze schedule for migration; do not overlap schema/code changes')
    serving = s.client('lambda').get_function_configuration(FunctionName='shopify_serving_sync_neondb')
    if serving['CodeSha256'] != args.compatible_serving_sha256 or serving['LastUpdateStatus'] != 'Successful':
        raise ValueError('Deploy and verify compatible serving package first')
    args.audit_dir.mkdir(parents=True,exist_ok=False,mode=0o700)
    lock = WriterLock(Storage(s.client('s3')))
    records = []
    def journal(entry):
        records.append(entry)
        (args.audit_dir/'queries.json').write_text(json.dumps(records,indent=2))
        lock.journal(entry)
    class Context:
        def get_remaining_time_in_millis(self): return 600_000
    queries = AthenaQueries(s.client('athena'),Context(),journal)
    # On failure retain lock/audit for inspection; do not retry uncertain DDL.
    for label,sql in commands:
        queries.run(label,sql)
    validate_tables(glue)
    if digest(view_sql(glue.get_table(DatabaseName=SILVER,Name=CURRENT_ORDERS)['Table'])) != NEW_HASH:
        raise ValueError('Silver readback differs from reviewed contract')
    if digest(view_sql(glue.get_table(DatabaseName=SILVER,Name=CURRENT_ITEMS)['Table'])) != ITEMS_HASH:
        raise ValueError('Item view readback differs from reviewed contract')
    lock.release()
    print(json.dumps({'migrated':True,'scanned_bytes':queries.scanned_bytes,
                      'bronze_schedule':'still disabled; deploy Bronze code before restoring'}))


if __name__ == '__main__': main()
