"""Enable the existing daily schedule only after a published runtime smoke test."""

import argparse
import hashlib
import json

from deploy import ACCOUNT, REGION, NAME, ROLE, FUNCTION_ARN, SCHEDULE, SCHEDULER_ROLE, package
from worker import BUCKET, CONTROL, LOCK, MANIFEST, VERSION


def verify_schedule(schedule):
    expected = dict(Name=SCHEDULE, GroupName='default',
                    ScheduleExpression='cron(30 3 * * ? *)', ScheduleExpressionTimezone='America/Phoenix',
                    FlexibleTimeWindow={'Mode': 'OFF'},
                    Target=dict(Arn=FUNCTION_ARN, RoleArn=SCHEDULER_ROLE, Input='{"mode":"process_pending"}',
                                RetryPolicy={'MaximumRetryAttempts': 3, 'MaximumEventAgeInSeconds': 3600}))
    if any(schedule.get(key) != value for key, value in expected.items()):
        raise ValueError('Schedule differs from approved target/timing; refusing to change it')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--verified-manifest-key', required=True)
    args = parser.parse_args()
    if not args.apply or not MANIFEST.fullmatch(args.verified_manifest_key):
        parser.error('--apply and a valid completed manifest are required')
    import base64
    import boto3
    from botocore.config import Config
    session = boto3.Session(profile_name='default', region_name=REGION)
    opts = Config(connect_timeout=5, read_timeout=30, retries={'total_max_attempts': 3})
    client = lambda name: session.client(name, config=opts)
    if client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected account')
    s3 = client('s3')
    state_key = CONTROL + 'batches/' + hashlib.sha256(args.verified_manifest_key.encode()).hexdigest() + '.json'
    state = json.load(s3.get_object(Bucket=BUCKET, Key=state_key)['Body'])
    if (state.get('status') != 'published' or state.get('version') != VERSION
            or not state.get('publication') or not state.get('steps')):
        raise ValueError('A successful runtime write/reconciliation test is required')
    if json.load(s3.get_object(Bucket=BUCKET, Key=LOCK)['Body'])['status'] != 'idle':
        raise ValueError('Writer lock is held; resolve before enabling')
    deployed = client('lambda').get_function_configuration(FunctionName=NAME)
    if (deployed['State'] != 'Active' or deployed['Role'] != ROLE
            or deployed['CodeSha256'] != base64.b64encode(hashlib.sha256(package()).digest()).decode()):
        raise ValueError('Deployed code or role differs from validated local package')
    scheduler = client('scheduler')
    current = scheduler.get_schedule(Name=SCHEDULE, GroupName='default')
    verify_schedule(current)
    fields = ('Name', 'GroupName', 'ScheduleExpression', 'ScheduleExpressionTimezone',
              'FlexibleTimeWindow', 'Target', 'Description', 'StartDate', 'EndDate',
              'KmsKeyArn', 'ActionAfterCompletion')
    update = {key: current[key] for key in fields if key in current}
    scheduler.update_schedule(**update, State='ENABLED')
    actual = scheduler.get_schedule(Name=SCHEDULE, GroupName='default')
    verify_schedule(actual)
    if actual['State'] != 'ENABLED':
        raise ValueError('Enable readback failed')
    print(json.dumps({'schedule': SCHEDULE, 'state': actual['State'],
                      'expression': actual['ScheduleExpression'], 'timezone': actual['ScheduleExpressionTimezone']}))


if __name__ == '__main__':
    main()
