"""Run resumable, bounded identity batches; output only operational counters."""
import argparse
import json
import time
from pathlib import Path


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--profile', default='dev')
    p.add_argument('--journal', type=Path, required=True)
    p.add_argument('--max-invocations', type=int, default=80)
    p.add_argument('--entity', choices=['customers','orders','companies'])
    a = p.parse_args()
    import boto3
    from botocore.config import Config
    s = boto3.Session(profile_name=a.profile, region_name='us-west-1')
    if s.client('sts').get_caller_identity()['Account'] != '377790490017':
        raise ValueError('Unexpected AWS account')
    c = s.client('lambda', config=Config(read_timeout=360, retries={'total_max_attempts':1}))
    event = {'mode':'sync_customer_data','maxPages':100}
    if a.entity:
        event['entity'] = a.entity
    for index in range(a.max_invocations):
        start = time.monotonic()
        response = c.invoke(FunctionName='gcp-shopify-fetch-orders', Payload=json.dumps(event).encode())
        result = json.loads(response['Payload'].read())
        if response.get('FunctionError'):
            # Error messages from this mode are deliberately sanitized by handler.
            raise RuntimeError(result.get('errorMessage','Customer capture failed'))
        result.update(invocation=index+1, elapsedSeconds=round(time.monotonic()-start,2))
        with a.journal.open('a') as f:
            f.write(json.dumps(result)+'\n')
        print(json.dumps(result), flush=True)
        if not result['resumeRequired']:
            return
    raise RuntimeError('Invocation limit reached; checkpoint saved, resume explicitly')


if __name__ == '__main__':
    main()
