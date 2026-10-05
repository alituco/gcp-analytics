"""Enable only after successful production load and zero-query replay."""
import argparse
from datetime import datetime, timezone
import json
from database import connect
from deploy import ACCOUNT,REGION,NAME,SCHEDULE,schedule_config


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply',action='store_true')
    p.add_argument('--allow-production',action='store_true')
    args=p.parse_args()
    if not args.apply or not args.allow_production:p.error('--apply --allow-production required')
    import boto3
    s=boto3.Session(region_name=REGION)
    if s.client('sts').get_caller_identity()['Account']!=ACCOUNT:raise ValueError('Wrong account')
    cfg=s.client('lambda').get_function_configuration(FunctionName=NAME)
    env=cfg.get('Environment',{}).get('Variables',{})
    if cfg['State']!='Active' or cfg['LastUpdateStatus']!='Successful' or env.get('SYNC_ENABLED')!='true':
        raise ValueError('Lambda is not ready')
    brand,shop=env['SHOPIFY_BRAND'],env['SHOPIFY_SHOP']
    conn=connect(env['DATABASE_URL'])
    try:
        cur=conn.cursor()
        cur.execute('''SELECT status,scanned_bytes FROM public.shopify_sync_runs
          WHERE brand_id=%s AND shop_domain=%s AND mode='sync' ORDER BY started_at DESC LIMIT 2''',(brand,shop))
        rows=cur.fetchall()
        if len(rows)!=2 or rows[0]!=['noop',0] or rows[1][0]!='succeeded':
            raise ValueError('Successful load followed by zero-scan replay required')
        cur.execute('''SELECT processed_batches,source_versions,latest_source_publication_at
          FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s''',(brand,shop))
        state=cur.fetchone()
        if not state or not state[0] or not state[1].get('batches'):
            raise ValueError('Incomplete checkpoint')
        if not state[2] or (datetime.now(timezone.utc)-state[2]).total_seconds()>36*3600:
            raise ValueError('Source is stale; investigate before enabling')
    finally:
        conn.rollback();conn.close()
    scheduler=s.client('scheduler'); current=scheduler.get_schedule(Name=SCHEDULE,GroupName='default')
    desired=schedule_config()
    if any(current.get(k)!=v for k,v in desired.items()):
        raise ValueError('Schedule differs from reviewed disabled configuration')
    desired['State']='ENABLED'
    scheduler.update_schedule(**desired)
    result=scheduler.get_schedule(Name=SCHEDULE,GroupName='default')
    if any(result.get(k)!=v for k,v in desired.items()):raise ValueError('Enabled schedule readback mismatch')
    print(json.dumps({k:result[k] for k in ('Name','State','ScheduleExpression','ScheduleExpressionTimezone')}))


if __name__=='__main__':main()
