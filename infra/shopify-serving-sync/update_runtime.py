"""Revision-guarded code-only update of the existing production serving Lambda."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

from deploy import ACCOUNT, REGION, NAME, ROLE


def update(session, package, expected_sha256):
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong account')
    client = session.client('lambda', region_name=REGION)
    before = client.get_function_configuration(FunctionName=NAME)
    if (before['FunctionArn'] != f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:{NAME}'
            or before['Role'] != ROLE or before['Runtime'] != 'python3.12'
            or before['Handler'] != 'worker.handler'
            or before['Architectures'] != ['arm64']
            or before['State'] != 'Active' or before['LastUpdateStatus'] != 'Successful'):
        raise ValueError('Unexpected existing function configuration')
    if before['CodeSha256'] != expected_sha256:
        raise ValueError('Existing code changed; review before updating')
    digest = base64.b64encode(hashlib.sha256(package).digest()).decode()
    if digest == before['CodeSha256']:
        return {'function': NAME, 'code_sha256': digest, 'updated': False}
    client.update_function_code(FunctionName=NAME, ZipFile=package,
                                RevisionId=before['RevisionId'], Publish=False)
    client.get_waiter('function_updated_v2').wait(
        FunctionName=NAME, WaiterConfig={'Delay': 2, 'MaxAttempts': 90})
    after = client.get_function_configuration(FunctionName=NAME)
    if after['CodeSha256'] != digest or after['LastUpdateStatus'] != 'Successful':
        raise ValueError('Deployment readback failed')
    for key in ('Role', 'Runtime', 'Handler', 'Architectures', 'Environment',
                'Timeout', 'MemorySize', 'VpcConfig', 'Layers', 'KMSKeyArn',
                'TracingConfig', 'DeadLetterConfig', 'EphemeralStorage'):
        if before.get(key) != after.get(key):
            raise ValueError('Function configuration changed during code update')
    return {'function': NAME, 'code_sha256': digest,
            'revision_id': after['RevisionId'], 'updated': True,
            'configuration_unchanged': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, required=True)
    parser.add_argument('--expected-sha256', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.apply:
        parser.error('--apply required')
    import boto3
    print(json.dumps(update(boto3.Session(region_name=REGION),
                            args.zip.read_bytes(), args.expected_sha256)))


if __name__ == '__main__':
    main()
