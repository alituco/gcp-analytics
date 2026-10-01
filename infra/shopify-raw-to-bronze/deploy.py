"""Create the bronze Lambda and DISABLED schedule. No IAM edits or Athena SQL."""

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import zipfile

from build_zip import FILES
from worker import ACCOUNT, REGION

NAME = 'gcp-shopify-raw-to-bronze'
ROLE = f'arn:aws:iam::{ACCOUNT}:role/{NAME}-role'
SCHEDULER_ROLE = f'arn:aws:iam::{ACCOUNT}:role/{NAME}-scheduler-role'
FUNCTION_ARN = f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:{NAME}'
SCHEDULE = NAME + '-daily'


def package():
    root, buffer = Path(__file__).resolve().parent, io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in FILES:
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, (root / name).read_bytes())
    return buffer.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.apply:
        parser.error('--apply required; creates AWS resources but leaves schedule disabled')
    import boto3
    from botocore.config import Config
    session = boto3.Session(profile_name='default', region_name=REGION)
    opts = Config(connect_timeout=5, read_timeout=30, retries={'total_max_attempts': 3})
    clients = {name: session.client(name, config=opts) for name in ('sts', 'iam', 'lambda', 'logs', 'scheduler')}
    if clients['sts'].get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    for name, expected in ((NAME + '-role', ROLE), (NAME + '-scheduler-role', SCHEDULER_ROLE)):
        if clients['iam'].get_role(RoleName=name)['Role']['Arn'] != expected:
            raise ValueError('Unexpected role')
    logs, function, scheduler = (clients[name] for name in ('logs', 'lambda', 'scheduler'))
    group = '/aws/lambda/' + NAME
    existing = logs.describe_log_groups(logGroupNamePrefix=group)['logGroups']
    if not any(row['logGroupName'] == group for row in existing):
        logs.create_log_group(logGroupName=group)
        logs.put_retention_policy(logGroupName=group, retentionInDays=30)
        print(json.dumps({'createdLogGroup': group, 'retentionDays': 30}), flush=True)
    code = package()
    digest = base64.b64encode(hashlib.sha256(code).digest()).decode()
    try:
        current = function.get_function_configuration(FunctionName=NAME)
    except function.exceptions.ResourceNotFoundException:
        current = function.create_function(FunctionName=NAME, Runtime='python3.12', Role=ROLE,
            Handler='worker.handler', Code={'ZipFile': code}, PackageType='Zip',
            Architectures=['arm64'], Timeout=300, MemorySize=1024,
            Description='Shopify completed raw batches to bronze Iceberg via bounded Athena SQL')
        print(json.dumps({'createdLambda': current['FunctionArn'], 'zipBytes': len(code)}), flush=True)
    if (current['CodeSha256'] != digest or current['Role'] != ROLE
            or current['Runtime'] != 'python3.12' or current['Handler'] != 'worker.handler'
            or current['Timeout'] != 300 or current['MemorySize'] != 1024):
        raise ValueError('Existing function differs: refuse to overwrite; review separately')
    function.get_waiter('function_active_v2').wait(FunctionName=NAME, WaiterConfig={'Delay': 2, 'MaxAttempts': 25})
    if function.get_function_concurrency(FunctionName=NAME).get('ReservedConcurrentExecutions') is not None:
        raise ValueError('Unexpected reserved concurrency; review separately')
    function.put_function_event_invoke_config(FunctionName=NAME,
        MaximumRetryAttempts=2, MaximumEventAgeInSeconds=3600)
    desired = dict(Name=SCHEDULE, GroupName='default', State='DISABLED',
        ScheduleExpression='cron(30 3 * * ? *)', ScheduleExpressionTimezone='America/Phoenix',
        FlexibleTimeWindow={'Mode': 'OFF'},
        Target=dict(Arn=FUNCTION_ARN, RoleArn=SCHEDULER_ROLE, Input='{"mode":"process_pending"}',
                    RetryPolicy={'MaximumRetryAttempts': 3, 'MaximumEventAgeInSeconds': 3600}))
    try:
        current_schedule = scheduler.get_schedule(Name=SCHEDULE, GroupName='default')
        if any(current_schedule[key] != value for key, value in desired.items()):
            raise ValueError('Existing schedule differs: refuse to overwrite')
    except scheduler.exceptions.ResourceNotFoundException:
        scheduler.create_schedule(**desired)
    print(json.dumps({'lambda': FUNCTION_ARN, 'codeSha256': digest, 'schedule': SCHEDULE,
                      'scheduleState': 'DISABLED', 'athenaQueriesExecuted': 0}), flush=True)


if __name__ == '__main__':
    main()
