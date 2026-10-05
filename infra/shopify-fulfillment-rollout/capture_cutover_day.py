"""Capture the elapsed part of today's store-local day without resetting a checkpoint.

Uses the existing fetch contract and existing raw prefix. Requires explicit apply,
the reviewed deployed fetch hash, and the existing ignored Shopify credential file.
The normal Bronze worker can publish the resulting completed manifest.
"""
import argparse
from datetime import datetime, time, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
from uuid import uuid4
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'infra/shopify-fetch-orders/src'))
from ingestion import Shopify, Storage, collect_batch, settings, stamp


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', required=True)
    parser.add_argument('--expected-code-sha256', required=True)
    parser.add_argument('--credentials-file', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    args = parser.parse_args()
    import boto3
    from dotenv import dotenv_values
    session = boto3.Session(profile_name='dev', region_name='us-west-1')
    if session.client('sts').get_caller_identity()['Account'] != '377790490017':
        raise ValueError('Unexpected account')
    deployed = session.client('lambda').get_function_configuration(FunctionName='gcp-shopify-fetch-orders')
    if deployed['CodeSha256'] != args.expected_code_sha256 or deployed['LastUpdateStatus'] != 'Successful':
        raise ValueError('Unexpected deployed fetch code')
    os.environ.update(deployed['Environment']['Variables'])
    config = settings()
    if not config['fulfillmentHistoryEnabled']:
        raise ValueError('Enable ongoing capture before closing the cutover gap')
    now = datetime.now(timezone.utc).replace(microsecond=0)
    zone = ZoneInfo('America/Chicago')
    lower = datetime.combine(now.astimezone(zone).date(), time.min, zone).astimezone(timezone.utc)
    upper = now - timedelta(minutes=2)
    if upper <= lower:
        raise ValueError('No completed portion of the current day')
    args.audit_dir.mkdir(mode=0o700, parents=True, exist_ok=False)
    storage = Storage(session.client('s3'), config)
    before = storage.call('get_object', Key=config['checkpointKey'])['Body'].read()
    api = Shopify(config, None)
    credentials = dotenv_values(args.credentials_file, interpolate=False)
    api.authenticate((credentials['SHOPIFY_CLIENT_ID'], credentials['SHOPIDY_SECRET']))
    result, _, manifest = collect_batch(config, storage, api, lower, upper, now, uuid4().hex,
        None, created=True, fulfillment=True, financial=False,
        extra_filter=f"created_at:>='{stamp(lower)}'")
    key = result['completionUri'].removeprefix('s3://' + config['bucket'] + '/')
    saved = json.loads(storage.call('get_object', Key=key)['Body'].read())
    if saved != manifest:
        raise ValueError('Completion manifest readback mismatch')
    after = storage.call('get_object', Key=config['checkpointKey'])['Body'].read()
    result.update(capturePurpose='cutover_current_day', regularCheckpointUnchanged=before == after,
                  checkpointBeforeSha256=hashlib.sha256(before).hexdigest(),
                  checkpointAfterSha256=hashlib.sha256(after).hexdigest())
    (args.audit_dir / 'result.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result))


if __name__ == '__main__':
    main()
