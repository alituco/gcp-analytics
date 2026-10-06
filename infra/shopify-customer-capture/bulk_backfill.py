"""Operator-only acceleration for full customer/order-contact history.

Shopify's bulk export is a read operation. Only COMPLETED, count-verified exports
are imported. Existing per-page Neon upserts/checkpoints handle concurrent runs.
Signed download URLs, records and credentials are never printed.
"""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
import uuid

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent/'shopify-fetch-orders/src'))
from customer_queries import FIELDS, CHILDREN, PAGE
from customer_database import Database, connect
from ingestion import Shopify, Storage, settings, parse_time
from shopify_api import NoRedirects


def document(entity, upper):
    if entity not in ('customers', 'orders'):
        raise ValueError('Unsupported bulk entity')
    fields = FIELDS[entity]
    for field, subfields in CHILDREN[entity].items():
        old = f'{field}(first:5) {{ nodes {{ {subfields} }} {PAGE} }}'
        if old not in fields:
            raise ValueError('Query contract changed; review bulk conversion')
        fields = fields.replace(old, f'{field} {{ edges {{ node {{ {subfields} __typename }} }} }}')
    return ('{ ' + entity + '(query:' + json.dumps("updated_at:<'" + upper + "'")
            + ') { edges { node { ' + fields + ' } } } }')


def parse_export(lines, entity, expected_roots, expected_objects):
    roots, seen, total = {}, set(), 0
    type_fields = {'MailingAddress':'addressesV2', 'Metafield':'metafields',
                   'BasicEvent':'events', 'CommentEvent':'events'}
    root_prefix = 'gid://shopify/' + ('Customer/' if entity == 'customers' else 'Order/')
    for line in lines:
        record = json.loads(line)
        total += 1
        parent = record.pop('__parentId', None)
        ident = record.get('id')
        if not ident or (parent, ident) in seen:
            raise ValueError('Missing or duplicate export object')
        seen.add((parent, ident))
        if parent is None:
            if not ident.startswith(root_prefix):
                raise ValueError('Unexpected export root')
            parse_time(record['updatedAt'])
            if any(field in record for field in CHILDREN[entity]):
                raise ValueError('Unexpected inline bulk connection')
            record.update({field: [] for field in CHILDREN[entity]})
            roots[ident] = record
        else:
            field = type_fields.get(record.get('__typename'))
            if parent not in roots or field not in CHILDREN[entity]:
                raise ValueError('Unknown child or missing parent')
            if field != 'events':
                record.pop('__typename', None)
            roots[parent][field].append(record)
    if len(roots) != int(expected_roots) or total != int(expected_objects):
        raise ValueError('Bulk export count mismatch')
    return list(roots.values())


def main():
    p = argparse.ArgumentParser()
    p.add_argument('phase', choices=['start', 'status', 'import'])
    p.add_argument('--entity', choices=['customers','orders'], required=True)
    p.add_argument('--operations', type=Path, required=True)
    p.add_argument('--profile', default='dev')
    p.add_argument('--shopify-env', type=Path)
    p.add_argument('--directory', type=Path, required=True)
    a = p.parse_args()
    import boto3
    boto3.setup_default_session(profile_name=a.profile, region_name='us-west-1')
    s = boto3.Session(profile_name=a.profile, region_name='us-west-1')
    if s.client('sts').get_caller_identity()['Account'] != '377790490017':
        raise ValueError('Unexpected AWS account')
    env = s.client('lambda').get_function_configuration(FunctionName='gcp-shopify-fetch-orders')['Environment']['Variables']
    os.environ.update(env)
    config = settings()
    api = Shopify(config, None)
    if a.shopify_env:
        from dotenv import dotenv_values
        credentials = dotenv_values(a.shopify_env, interpolate=False)
        api.authenticate((credentials['SHOPIFY_CLIENT_ID'],
            credentials.get('SHOPIFY_CLIENT_SECRET') or credentials['SHOPIDY_SECRET']))
    else:
        api.authenticate()
    ops = json.loads(a.operations.read_text()) if a.operations.exists() else {}
    conn = connect(env['CUSTOMER_DATABASE_URL'])
    db = Database(conn, config['shop'])
    try:
        if a.phase == 'start':
            if a.entity in ops:
                raise ValueError('An export is already recorded; inspect its status')
            _, state = db.state(a.entity)
            window = state.get('window') or {}
            if not window.get('full'):
                raise ValueError('No unfinished full capture to accelerate')
            doc = document(a.entity, window['upper'])
            data = api.query('''mutation($query:String!){bulkOperationRunQuery(query:$query){
                bulkOperation{id status} userErrors{field message}}}''', {'query':doc})['data']['bulkOperationRunQuery']
            if data.get('userErrors') or not data.get('bulkOperation'):
                raise ValueError('Bulk query rejected')
            ops[a.entity] = {'id':data['bulkOperation']['id'],'upper':window['upper'],'query':doc}
            a.operations.write_text(json.dumps(ops))
            print(json.dumps({'entity':a.entity,'status':data['bulkOperation']['status']}))
            return
        op = ops[a.entity]
        if op['query'] != document(a.entity, op['upper']):
            raise ValueError('Export query differs from reviewed contract')
        status = api.query('''query($id:ID!){node(id:$id){... on BulkOperation{
            id status errorCode objectCount rootObjectCount fileSize url createdAt completedAt}}}''',
            {'id':op['id']})['data']['node']
        safe = {key:status.get(key) for key in ('id','status','errorCode','objectCount','rootObjectCount','fileSize')}
        if a.phase == 'status':
            print(json.dumps(safe))
            return
        if status['status'] != 'COMPLETED' or status.get('errorCode'):
            raise ValueError('Only complete successful exports may be imported')
        a.directory.mkdir(mode=0o700, exist_ok=True)
        path = a.directory/(a.entity + '-' + op['id'].rsplit('/',1)[-1] + '.jsonl')
        if not path.exists():
            u = urlsplit(status['url'])
            if u.scheme != 'https' or u.hostname != 'storage.googleapis.com':
                raise ValueError('Unexpected bulk download host')
            with build_opener(NoRedirects()).open(Request(status['url']),timeout=60) as response:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd,'wb') as out:
                    total = 0
                    while chunk := response.read(1024*1024):
                        total += len(chunk)
                        if total > 1_000_000_000:
                            raise ValueError('Export too large for this operator importer')
                        out.write(chunk)
        if path.stat().st_size != int(status['fileSize']):
            raise ValueError('Incomplete export download; remove partial local file and retry')
        with path.open() as lines:
            records = parse_export(lines,a.entity,status['rootObjectCount'],status['objectCount'])
        storage = Storage(s.client('s3'), config)
        raw_bytes = 0
        for offset in range(0,len(records),250):
            batch = records[offset:offset+250]
            key = config['prefix'] + 'identity/' + a.entity + '/bulk/' + str(uuid.uuid4()) + '.json.gz'
            raw = storage.put(key,{'schemaVersion':1,'shop':config['shop'],'entity':a.entity,
                'capturedAt':status['createdAt'],'bulkOperationId':op['id'],'complete':True,'records':batch},compressed=True)
            raw_bytes += raw['bytes']
            for attempt in range(20):
                revision, state = db.state(a.entity)
                if db.publish(a.entity,revision,state,batch,status['createdAt'],raw):
                    break
            else:
                raise ValueError('Concurrent writes prevented import; rerun safely')
        # Advance only after every root and child was parsed, archived and saved.
        for attempt in range(20):
            revision, state = db.state(a.entity)
            window = state.get('window') or {}
            if window.get('full') and window.get('upper') == op['upper']:
                state.pop('window')
            if not state.get('lastWindowEnd') or parse_time(state['lastWindowEnd']) < parse_time(op['upper']):
                state['lastWindowEnd'] = op['upper']
                state['lastWindowCount'] = len(records)
            if not state.get('lastFullAt') or parse_time(state['lastFullAt']) <= parse_time(op['upper']):
                state['lastFullAt'], state['lastFullCount'] = op['upper'], len(records)
            if db.publish(a.entity,revision,state,[],status['createdAt'],{}):
                break
        else:
            raise ValueError('Checkpoint could not be finalized; rerun safely')
        print(json.dumps({**safe,'entity':a.entity,'importedRoots':len(records),'rawBytes':raw_bytes,'athenaScannedBytes':0}))
    finally:
        conn.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        raise SystemExit('Bulk capture failed: ' + type(error).__name__) from None
