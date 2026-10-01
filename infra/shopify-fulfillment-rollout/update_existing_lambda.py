"""Update one existing Shopify Lambda without changing roles or schedules."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

ACCOUNT, REGION = '377790490017', 'us-west-1'
FUNCTIONS = ('gcp-shopify-fetch-orders', 'gcp-shopify-raw-to-bronze', 'shopify_serving_sync_neondb')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--function', choices=FUNCTIONS, required=True)
    parser.add_argument('--expected-code-sha256', required=True)
    parser.add_argument('--zip', type=Path)
    parser.add_argument('--gate', choices=('true', 'false'))
    parser.add_argument('--profile', default='dev')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.zip and args.gate is None:
        parser.error('Specify --zip and/or --gate')
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    client = session.client('lambda')
    current = client.get_function_configuration(FunctionName=args.function)
    original_config = dict(current)
    if (current['CodeSha256'] != args.expected_code_sha256
            or current['LastUpdateStatus'] != 'Successful'
            or current['State'] != 'Active'):
        raise ValueError('Lambda changed or is not ready; review before retrying')
    original_env = current.get('Environment', {}).get('Variables', {})
    body = args.zip.read_bytes() if args.zip else None
    expected_hash = base64.b64encode(hashlib.sha256(body).digest()).decode() if body else current['CodeSha256']
    expected_env = dict(original_env)
    if args.gate is not None:
        expected_env['FULFILLMENT_HISTORY_ENABLED'] = args.gate
    if args.apply:
        if body:
            client.update_function_code(FunctionName=args.function, ZipFile=body, RevisionId=current['RevisionId'])
            client.get_waiter('function_updated_v2').wait(FunctionName=args.function)
            current = client.get_function_configuration(FunctionName=args.function)
            if current['CodeSha256'] != expected_hash:
                raise ValueError('Updated package hash mismatch')
        if original_env != expected_env:
            if current.get('Environment', {}).get('Variables', {}) != original_env:
                raise ValueError('Environment changed concurrently; refusing replacement')
            client.update_function_configuration(FunctionName=args.function,
                RevisionId=current['RevisionId'], Environment={'Variables': expected_env})
            client.get_waiter('function_updated_v2').wait(FunctionName=args.function)
        result = client.get_function_configuration(FunctionName=args.function)
        if result['CodeSha256'] != expected_hash or result.get('Environment', {}).get('Variables', {}) != expected_env:
            raise ValueError('Code/environment readback mismatch')
        for field in ('Role', 'Handler', 'Runtime', 'Timeout', 'MemorySize'):
            if result[field] != original_config[field]:
                raise ValueError('Unrelated configuration changed: ' + field)
    print(json.dumps({'status': 'applied' if args.apply else 'preview', 'function': args.function,
                      'code_sha256': expected_hash,
                      'fulfillment_gate': expected_env.get('FULFILLMENT_HISTORY_ENABLED', 'false'),
                      'iam_changes': 0, 'schedule_changes': 0}))


if __name__ == '__main__':
    main()
