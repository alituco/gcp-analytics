"""Code/financial-gate update of one existing Lambda; no IAM/schedule changes."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import urllib.request

ACCOUNT, REGION = '377790490017', 'us-west-1'
FUNCTIONS = ('gcp-shopify-fetch-orders', 'gcp-shopify-raw-to-bronze', 'shopify_serving_sync_neondb')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--function', choices=FUNCTIONS, required=True)
    parser.add_argument('--expected-code-sha256', required=True)
    parser.add_argument('--zip', type=Path)
    parser.add_argument('--financial-gate', choices=('true', 'false'))
    parser.add_argument('--profile', default='dev')
    parser.add_argument('--audit-dir', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.zip and args.financial_gate is None:
        parser.error('Specify --zip and/or --financial-gate')
    if args.apply and not args.audit_dir:
        parser.error('Apply requires an audit directory outside Git')
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    client = session.client('lambda')
    function = client.get_function(FunctionName=args.function)
    original = function['Configuration']
    if (original['CodeSha256'] != args.expected_code_sha256 or original['State'] != 'Active'
            or original['LastUpdateStatus'] != 'Successful'):
        raise ValueError('Lambda changed or is not ready; review before retrying')
    original_env = original.get('Environment', {}).get('Variables', {})
    if original_env.get('FULFILLMENT_HISTORY_ENABLED') != 'true':
        raise ValueError('Expected deployed fulfillment capture to remain enabled')
    expected_env = dict(original_env)
    if args.financial_gate is not None:
        expected_env['FINANCIAL_HISTORY_ENABLED'] = args.financial_gate
    body = args.zip.read_bytes() if args.zip else None
    expected_hash = base64.b64encode(hashlib.sha256(body).digest()).decode() if body else original['CodeSha256']
    if args.apply:
        args.audit_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
        config_file = args.audit_dir / 'configuration-before.json'
        config_file.write_text(json.dumps(original))
        config_file.chmod(0o600)
        backup = urllib.request.urlopen(function['Code']['Location']).read()
        if base64.b64encode(hashlib.sha256(backup).digest()).decode() != original['CodeSha256']:
            raise ValueError('Rollback ZIP hash mismatch')
        (args.audit_dir / 'before.zip').write_bytes(backup)
        current = original
        if body:
            client.update_function_code(FunctionName=args.function, ZipFile=body, RevisionId=current['RevisionId'])
            client.get_waiter('function_updated_v2').wait(FunctionName=args.function)
            current = client.get_function_configuration(FunctionName=args.function)
            if current['CodeSha256'] != expected_hash:
                raise ValueError('Updated package hash mismatch')
        if expected_env != original_env:
            if current.get('Environment', {}).get('Variables', {}) != original_env:
                raise ValueError('Environment changed concurrently; refusing replacement')
            client.update_function_configuration(FunctionName=args.function, RevisionId=current['RevisionId'],
                                                 Environment={'Variables': expected_env})
            client.get_waiter('function_updated_v2').wait(FunctionName=args.function)
        result = client.get_function_configuration(FunctionName=args.function)
        if result['CodeSha256'] != expected_hash or result.get('Environment', {}).get('Variables', {}) != expected_env:
            raise ValueError('Code/environment readback mismatch')
        for field in ('Role', 'Runtime', 'Handler', 'MemorySize', 'Timeout', 'Architectures'):
            if result.get(field) != original.get(field):
                raise ValueError('Unrelated configuration changed: ' + field)
        (args.audit_dir / 'result.json').write_text(json.dumps(dict(function=args.function, code_sha256=expected_hash,
            financial_gate=expected_env.get('FINANCIAL_HISTORY_ENABLED', 'false'), iam_changes=0, schedule_changes=0)))
    print(json.dumps(dict(status='applied' if args.apply else 'preview', function=args.function,
        code_sha256=expected_hash, financial_gate=expected_env.get('FINANCIAL_HISTORY_ENABLED', 'false'),
        fulfillment_gate=expected_env['FULFILLMENT_HISTORY_ENABLED'], iam_changes=0, schedule_changes=0)))


if __name__ == '__main__':
    main()
