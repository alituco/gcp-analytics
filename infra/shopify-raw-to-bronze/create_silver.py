"""Create new silver views + an immutable-as-of Iceberg reporting snapshot.

Explicit operator apply only. Refuses existing names; does not replace/drop
tables or create schedules/IAM. Query journals and result summaries stay local.
"""
import argparse
import json
from pathlib import Path
from uuid import uuid4
from athena_runtime import AthenaQueries, WORKGROUP
from worker import ACCOUNT, REGION, BUCKET
from silver import (SILVER, CURRENT_ORDERS, CURRENT_ITEMS, SALES,
                    orders_select, items_select, sales_select, comparison_sql)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true', required=True)
    p.add_argument('--audit-dir', type=Path, required=True)
    args = p.parse_args()
    import boto3
    sts, glue, athena = [boto3.client(n, region_name=REGION) for n in ('sts','glue','athena')]
    if sts.get_caller_identity()['Account'] != ACCOUNT: raise ValueError('Wrong account')
    glue.get_database(Name=SILVER)
    for name in (CURRENT_ORDERS, CURRENT_ITEMS, SALES):
        try: glue.get_table(DatabaseName=SILVER, Name=name)
        except glue.exceptions.EntityNotFoundException: pass
        else: raise ValueError('Refuse overwriting existing object: ' + name)
    cfg = athena.get_work_group(WorkGroup=WORKGROUP)['WorkGroup']['Configuration']
    if cfg['EngineVersion']['EffectiveEngineVersion'] != 'Athena engine version 3':
        raise ValueError('Expected engine 3')
    args.audit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    class Context:
        def get_remaining_time_in_millis(self): return 600_000
    journal = []
    def record(v):
        journal.append(v)
        (args.audit_dir/'queries.json').write_text(json.dumps(journal, indent=2))
    queries = AthenaQueries(athena, Context(), record)
    for name, select in ((CURRENT_ORDERS, orders_select()), (CURRENT_ITEMS, items_select())):
        queries.run('create_'+name, f'CREATE VIEW {SILVER}.{name} AS {select}')
    location = f's3://{BUCKET}/silver/shopify/api/order_sales_snapshot_v1/{uuid4().hex}/'
    queries.run('materialize', f"CREATE TABLE {SILVER}.{SALES} WITH ("
        "table_type='ICEBERG', is_external=false, format='PARQUET', write_compression='SNAPPY', "
        f"location='{location}', partitioning=ARRAY['brand_id','month(order_date)']) AS {sales_select()}")
    checks = queries.run('quality_checks', f"""SELECT
      (SELECT count(*)-count(DISTINCT (brand_id,shop_domain,order_id)) FROM {SILVER}.{CURRENT_ORDERS}),
      (SELECT count(*)-count(DISTINCT (brand_id,shop_domain,order_id,line_item_id)) FROM {SILVER}.{CURRENT_ITEMS}),
      (SELECT count(*) FROM {SILVER}.{CURRENT_ORDERS}),
      (SELECT count(*) FROM {SILVER}.{CURRENT_ITEMS}),
      (SELECT count(*) FROM {SILVER}.{SALES})""", True)
    if checks[0][:2] != ['0','0'] or checks[0][2] != checks[0][4]:
        raise ValueError('Silver count/key validation failed')
    comparison = queries.run('comparison', comparison_sql(), True)
    result = dict(quality=checks, comparison=comparison, scannedBytes=queries.scanned_bytes,
                  physicalTable=SILVER+'.'+SALES, location=location)
    (args.audit_dir/'result.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result), flush=True)


if __name__ == '__main__': main()
