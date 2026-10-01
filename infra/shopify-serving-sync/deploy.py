"""Create Lambda and disabled schedule. Never edits IAM or runs Athena queries."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

ACCOUNT, REGION = '377790490017','us-west-1'
NAME = 'shopify_serving_sync_neondb'
ROLE = f'arn:aws:iam::{ACCOUNT}:role/gcp-shopify-serving-sync-role'
SCHEDULER_ROLE = f'arn:aws:iam::{ACCOUNT}:role/gcp-shopify-serving-sync-scheduler-role'
FUNCTION = f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:{NAME}'
SCHEDULE = 'shopify_serving_layer_sync'


def schedule_config():
    return dict(Name=SCHEDULE,GroupName='default',State='DISABLED',
        ScheduleExpression='cron(0 4 * * ? *)',ScheduleExpressionTimezone='America/Phoenix',
        FlexibleTimeWindow={'Mode':'OFF'},
        Target={'Arn':FUNCTION,'RoleArn':SCHEDULER_ROLE,'Input':'{"mode":"sync"}',
                'RetryPolicy':{'MaximumRetryAttempts':2,'MaximumEventAgeInSeconds':3600}})


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--zip',type=Path,required=True)
    p.add_argument('--apply',action='store_true')
    args=p.parse_args()
    if not args.apply: p.error('--apply required')
    import boto3
    s=boto3.Session(region_name=REGION)
    if s.client('sts').get_caller_identity()['Account']!=ACCOUNT: raise ValueError('Wrong account')
    for role in (ROLE,SCHEDULER_ROLE):
        if s.client('iam').get_role(RoleName=role.rsplit('/',1)[1])['Role']['Arn']!=role:
            raise ValueError('Unexpected role')
    function=s.client('lambda'); logs=s.client('logs'); scheduler=s.client('scheduler')
    code=args.zip.read_bytes(); digest=base64.b64encode(hashlib.sha256(code).digest()).decode()
    group='/aws/lambda/'+NAME
    if not any(x['logGroupName']==group for x in logs.describe_log_groups(logGroupNamePrefix=group)['logGroups']):
        logs.create_log_group(logGroupName=group)
        logs.put_retention_policy(logGroupName=group,retentionInDays=30)
        print(json.dumps({'created_log_group':group}),flush=True)
    try:
        existing=function.get_function_configuration(FunctionName=NAME)
    except function.exceptions.ResourceNotFoundException:
        existing=function.create_function(FunctionName=NAME,Runtime='python3.12',Role=ROLE,
            Handler='worker.handler',PackageType='Zip',Code={'ZipFile':code},
            Architectures=['arm64'],MemorySize=512,Timeout=600,
            Description='Published Shopify order/item snapshots to Neon; no source writes',
            Environment={'Variables':{'SYNC_ENABLED':'false'}})
        print(json.dumps({'created_lambda':existing['FunctionArn'],'zip_bytes':len(code)}),flush=True)
    if existing['CodeSha256']!=digest or existing['Role']!=ROLE:
        raise ValueError('Existing function differs; refusing overwrite')
    function.get_waiter('function_active_v2').wait(FunctionName=NAME,WaiterConfig={'Delay':2,'MaxAttempts':25})
    function.put_function_event_invoke_config(FunctionName=NAME,MaximumRetryAttempts=1,MaximumEventAgeInSeconds=3600)
    desired=schedule_config()
    try:
        current=scheduler.get_schedule(Name=SCHEDULE,GroupName='default')
        if any(current[k]!=v for k,v in desired.items()): raise ValueError('Existing schedule differs')
    except scheduler.exceptions.ResourceNotFoundException:
        scheduler.create_schedule(**desired)
    print(json.dumps({'lambda':NAME,'code_sha256':digest,'schedule':SCHEDULE,'state':'DISABLED','athena_queries':0}))


if __name__=='__main__': main()
