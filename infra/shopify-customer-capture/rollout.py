"""Explicit operator rollout. Never prints credentials or customer records."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import secrets
from urllib.parse import quote, urlsplit, urlunsplit

from customer_database import connect

ACCOUNT = '377790490017'
REGION = 'us-west-1'
FUNCTION = 'gcp-shopify-fetch-orders'
SCHEDULE = 'gcp-shopify-customer-capture'
ROLE = 'shopify_customer_capture'


def main():
    p = argparse.ArgumentParser()
    p.add_argument('phase', choices=['configure', 'deploy', 'pilot', 'enable', 'disable'])
    p.add_argument('--profile', default='dev')
    p.add_argument('--env-file', type=Path)
    p.add_argument('--zip', type=Path)
    p.add_argument('--expected-sha256')
    p.add_argument('--apply', action='store_true')
    a = p.parse_args()
    if not a.apply:
        p.error('Explicit --apply is required')
    import boto3
    session = boto3.Session(profile_name=a.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    client = session.client('lambda')
    cfg = client.get_function_configuration(FunctionName=FUNCTION)
    env = cfg['Environment']['Variables']
    if env.get('SHOPIFY_SHOP_DOMAIN') != 'dunn-brothers-coffee.myshopify.com':
        raise ValueError('Unexpected shop')
    if cfg['State'] != 'Active' or cfg['LastUpdateStatus'] != 'Successful':
        raise ValueError('Function update already in progress')
    if a.phase in ('configure', 'deploy') and cfg['CodeSha256'] != a.expected_sha256:
        raise ValueError('Unexpected deployed code hash')
    if a.phase == 'configure':
        from dotenv import dotenv_values
        url = dotenv_values(a.env_file, interpolate=False)['DATABASE_URL']
        parts = urlsplit(url)
        # Match the independently deployed serving database, without printing it.
        serving = client.get_function_configuration(FunctionName='shopify_serving_sync_neondb')
        live = urlsplit(serving['Environment']['Variables']['DATABASE_URL'])
        if (parts.hostname, parts.path) != (live.hostname, live.path):
            raise ValueError('Database must match existing Shopify serving database')
        if env.get('CUSTOMER_DATABASE_URL'):
            raise ValueError('Customer writer is already configured')
        conn = connect(url)
        try:
            cur = conn.cursor()
            cur.execute('SELECT 1 FROM pg_roles WHERE rolname=%s', (ROLE,))
            if cur.fetchone():
                raise ValueError('Writer exists; do not reset its password')
            conn.rollback()
            conn.autocommit = True
            migration = Path(__file__).resolve().parents[2]/'gcp-backend/src/migrations/0054_shopify_customer_capture.sql'
            cur.execute(migration.read_text())
            conn.autocommit = False
            password = secrets.token_urlsafe(48)
            cur.execute(f"CREATE ROLE {ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '{password}'")
            cur.execute(f'GRANT USAGE ON SCHEMA shopify_identity TO {ROLE}')
            cur.execute('SELECT current_database()')
            name = cur.fetchone()[0].replace('"','""')
            cur.execute(f'GRANT CONNECT ON DATABASE "{name}" TO {ROLE}')
            for table in ('customers','order_contacts','companies','sync_state'):
                cur.execute(f'GRANT SELECT,INSERT,UPDATE ON shopify_identity.{table} TO {ROLE}')
            cur.execute(f"ALTER ROLE {ROLE} SET statement_timeout='25s'")
            authority = quote(ROLE,safe='') + ':' + quote(password,safe='') + '@' + parts.hostname
            if parts.port:
                authority += ':' + str(parts.port)
            writer = urlunsplit((parts.scheme,authority,parts.path,'sslmode=verify-full',''))
            client.update_function_configuration(FunctionName=FUNCTION, RevisionId=cfg['RevisionId'],
                Environment={'Variables':{**env,'CUSTOMER_DATABASE_URL':writer,'CUSTOMER_CAPTURE_ENABLED':'false'}})
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    elif a.phase == 'deploy':
        body = a.zip.read_bytes()
        client.update_function_code(FunctionName=FUNCTION, RevisionId=cfg['RevisionId'], ZipFile=body)
        client.get_waiter('function_updated_v2').wait(FunctionName=FUNCTION)
        updated = client.get_function_configuration(FunctionName=FUNCTION)
        if updated['CodeSha256'] != base64.b64encode(hashlib.sha256(body).digest()).decode():
            raise ValueError('Deployed code hash mismatch')
        if updated['Environment'] != cfg['Environment']:
            raise ValueError('Unexpected environment change')
    else:
        enabled = a.phase in ('pilot', 'enable')
        if not env.get('CUSTOMER_DATABASE_URL'):
            raise ValueError('Writer has not been configured')
        client.update_function_configuration(FunctionName=FUNCTION, RevisionId=cfg['RevisionId'],
            Environment={'Variables':{**env,'CUSTOMER_CAPTURE_ENABLED':str(enabled).lower()}})
        client.get_waiter('function_updated_v2').wait(FunctionName=FUNCTION)
        if a.phase == 'pilot':
            print(json.dumps({'phase':'pilot','success':True,'scheduleChanged':False}))
            return
        scheduler = session.client('scheduler')
        original = scheduler.get_schedule(Name='gcp-shopify-fetch-orders')
        if original['Target']['Arn'] != f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}':
            raise ValueError('Unexpected existing scheduler target')
        definition = dict(Name=SCHEDULE, GroupName='default',
            Description='Shopify customer profiles and order contacts; independent of financial ingestion',
            ScheduleExpression='cron(15 3,9,15,21 * * ? *)', ScheduleExpressionTimezone='America/Phoenix',
            FlexibleTimeWindow={'Mode':'OFF'}, State='ENABLED' if enabled else 'DISABLED',
            Target={'Arn':original['Target']['Arn'], 'RoleArn':original['Target']['RoleArn'],
                    'Input':json.dumps({'mode':'sync_customer_data','maxPages':100}),
                    'RetryPolicy':{'MaximumRetryAttempts':3,'MaximumEventAgeInSeconds':3600}})
        try:
            scheduler.get_schedule(Name=SCHEDULE)
        except scheduler.exceptions.ResourceNotFoundException:
            scheduler.create_schedule(**definition)
        else:
            scheduler.update_schedule(**definition)
    print(json.dumps({'phase':a.phase,'success':True,'iamChanges':0,'athenaScannedBytes':0}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # SDK/SQL errors can contain the environment or PII. Details stay out of logs.
        raise SystemExit('Customer rollout failed: ' + type(error).__name__) from None
