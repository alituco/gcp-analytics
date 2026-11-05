#!/usr/bin/env python3
"""Patch only the existing serving Lambda code; preserve dependencies and config."""
import argparse
import base64
import hashlib
import io
import json
import pathlib
import subprocess
import tempfile
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent
FUNCTION = 'rusty_serving_sync_neondb'
ACCOUNT = '377790490017'
REGION = 'us-west-1'
FILES = ['lambda_function.py', 'catalog_runtime.py', 'catalog_sync.py', 'catalog_queries.py']
BASE_CODE_SHA256 = 'RBGM4DUm68jaPR+UkUKpWQ5raKhck8ZlJ1rpcmAEzTY='

def aws(profile, *args):
    p = subprocess.run(['aws', '--profile', profile, '--region', REGION, *args, '--output', 'json'], capture_output=True, text=True)
    if p.returncode:
        # CLI errors contain operation/permission details, not returned config.
        raise RuntimeError(p.stderr.strip())
    return json.loads(p.stdout) if p.stdout.strip() else {}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--profile',default='dev')
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--expected-code-sha',default=BASE_CODE_SHA256)
    args=parser.parse_args()
    if aws(args.profile,'sts','get-caller-identity')['Account'] != ACCOUNT:
        raise RuntimeError('Unexpected AWS account')
    meta=aws(args.profile,'lambda','get-function','--function-name',FUNCTION)
    before=meta['Configuration']
    if before['CodeSha256'] != args.expected_code_sha:
        raise RuntimeError('Live Lambda code changed. Review the new source before deploying.')
    original=urllib.request.urlopen(meta['Code']['Location'],timeout=30).read()
    if base64.b64encode(hashlib.sha256(original).digest()).decode() != before['CodeSha256']:
        raise RuntimeError('Downloaded package hash does not match Lambda')
    backup=pathlib.Path(tempfile.mkdtemp(prefix='item-catalog-serving-deploy-'))
    (backup/'before.zip').write_bytes(original)
    (backup/'before.zip').chmod(0o600)
    with zipfile.ZipFile(io.BytesIO(original)) as old, zipfile.ZipFile(backup/'after.zip','w',zipfile.ZIP_DEFLATED) as new:
        for entry in old.infolist():
            if entry.filename not in FILES:
                new.writestr(entry, old.read(entry.filename))
        for name in FILES:
            source=(ROOT/name).read_bytes()
            compile(source,name,'exec')
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            new.writestr(entry, source)
    (backup/'after.zip').chmod(0o600)
    command=['lambda','update-function-code','--function-name',FUNCTION,'--revision-id',before['RevisionId'],
             '--zip-file','fileb://'+str(backup/'after.zip')]
    if not args.apply:command.append('--dry-run')
    changed=aws(args.profile,*command)
    if args.apply:
        aws(args.profile,'lambda','wait','function-updated-v2','--function-name',FUNCTION)
        after=aws(args.profile,'lambda','get-function-configuration','--function-name',FUNCTION)
        for field in ['Environment','Role','Runtime','Handler','Timeout','MemorySize','Layers','VpcConfig','Architectures']:
            if before.get(field)!=after.get(field):raise RuntimeError('Unexpected configuration change: '+field)
        expected=base64.b64encode(hashlib.sha256((backup/'after.zip').read_bytes()).digest()).decode()
        if after['CodeSha256']!=expected:raise RuntimeError('Deployed package hash mismatch')
    (backup/'manifest.json').write_text(json.dumps({'function':FUNCTION,'region':REGION,'beforeCodeSha':before['CodeSha256'],
        'newCodeSha':changed.get('CodeSha256'),'applied':args.apply},indent=2))
    print(json.dumps({'function':FUNCTION,'applied':args.apply,'backup':str(backup),'codeSha':changed.get('CodeSha256')}))

if __name__=='__main__':main()
