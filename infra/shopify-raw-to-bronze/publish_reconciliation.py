"""Create a financial silver view and an explicitly date-scoped audit table."""
import argparse
import json
from pathlib import Path
from uuid import uuid4
from athena_runtime import AthenaQueries
from worker import ACCOUNT, REGION, BUCKET
from silver import SILVER, CURRENT_EVENTS, RECONCILIATION, events_select, reconciled_comparison_sql


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply',action='store_true',required=True)
    p.add_argument('--audit-dir',type=Path,required=True)
    args=p.parse_args()
    import boto3
    sts,glue,athena=[boto3.client(n,region_name=REGION) for n in ('sts','glue','athena')]
    if sts.get_caller_identity()['Account']!=ACCOUNT: raise ValueError('Wrong account')
    for name in (CURRENT_EVENTS,RECONCILIATION):
        try:glue.get_table(DatabaseName=SILVER,Name=name)
        except glue.exceptions.EntityNotFoundException:pass
        else:raise ValueError('Refuse overwriting existing object '+name)
    args.audit_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
    class Context:
        def get_remaining_time_in_millis(self):return 600_000
    journal=[]
    def record(v):
        journal.append(v);(args.audit_dir/'queries.json').write_text(json.dumps(journal,indent=2))
    q=AthenaQueries(athena,Context(),record)
    q.run('create_current_events',f'CREATE VIEW {SILVER}.{CURRENT_EVENTS} AS {events_select()}')
    location=f's3://{BUCKET}/silver/shopify/api/sales_reconciliation_v1/{uuid4().hex}/'
    q.run('materialize_reconciliation',f'CREATE TABLE {SILVER}.{RECONCILIATION} WITH ('
          "table_type='ICEBERG', is_external=false, format='PARQUET', write_compression='SNAPPY', "
          f"location='{location}') AS {reconciled_comparison_sql()}")
    rows=q.run('read_reconciliation',f'SELECT * FROM {SILVER}.{RECONCILIATION}',True)
    cols=[c['Name'] for c in glue.get_table(DatabaseName=SILVER,Name=RECONCILIATION)['Table']['StorageDescriptor']['Columns']]
    result=dict(rows=[dict(zip(cols,row)) for row in rows],scannedBytes=q.scanned_bytes)
    (args.audit_dir/'result.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result),flush=True)


if __name__=='__main__':main()
