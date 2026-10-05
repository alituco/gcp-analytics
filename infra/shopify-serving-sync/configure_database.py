"""Operator-only Neon bootstrap. No IAM edits, Athena queries or schedule changes.

Reads the normal application migration credential, creates only the reviewed
Shopify tables/login, and configures the Lambda while leaving sync disabled.
No secrets are printed or written to artifacts. Requires explicit production flag.
"""
import argparse
import json
from pathlib import Path
import secrets
from urllib.parse import urlsplit, urlunsplit, quote
from database import connect
from deploy import ACCOUNT, REGION, NAME

ROLE = 'shopify_serving_sync'
TABLES = ('serving.shopify_orders','serving.shopify_order_items',
          'public.shopify_sync_runs','public.shopify_sync_state')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file',required=True,type=Path)
    parser.add_argument('--expected-host',required=True)
    parser.add_argument('--allow-production',action='store_true')
    parser.add_argument('--apply',action='store_true')
    args = parser.parse_args()
    if not args.apply or not args.allow_production:
        parser.error('--apply and --allow-production required')
    import boto3
    from dotenv import dotenv_values
    url = dotenv_values(args.env_file,interpolate=False)['DATABASE_URL']
    parts = urlsplit(url)
    if parts.hostname != args.expected_host:
        raise ValueError('Database host does not match explicit target')
    session = boto3.Session(region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    client = session.client('lambda')
    cfg = client.get_function_configuration(FunctionName=NAME)
    env = cfg.get('Environment',{}).get('Variables',{})
    if env.get('DATABASE_URL') or env.get('SYNC_ENABLED') != 'false':
        raise ValueError('Function is already configured; review instead of overwriting')
    conn = connect(url)
    try:
        cur = conn.cursor()
        cur.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(ROLE,))
        if cur.fetchone(): raise ValueError('Writer login exists; do not reset it')
        for table in TABLES:
            cur.execute('SELECT to_regclass(%s)',(table,))
            if cur.fetchone()[0]: raise ValueError('Serving target exists; review migration manually')
        conn.rollback()
        conn.autocommit = True
        migration = Path(__file__).resolve().parents[2]/'gcp-backend/src/migrations/0050_shopify_serving_sync.sql'
        cur.execute(migration.read_text())
        fulfillment_migration = migration.with_name('0051_shopify_fulfillment_history.sql')
        cur.execute(fulfillment_migration.read_text())
        print(json.dumps({'migration_applied':migration.name,'tables_created':list(TABLES)}),flush=True)
        conn.autocommit = False
        password = secrets.token_urlsafe(48)
        # Generated URL-safe alphabet has no SQL quote characters. Never accept
        # a supplied password here or log this statement/URL.
        cur.execute(f"CREATE ROLE {ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '{password}'")
        cur.execute(f'GRANT USAGE ON SCHEMA serving,public TO {ROLE}')
        cur.execute('SELECT current_database()')
        dbname = cur.fetchone()[0].replace('"','""')
        cur.execute(f'GRANT CONNECT,TEMP ON DATABASE "{dbname}" TO {ROLE}')
        cur.execute(f'GRANT SELECT,INSERT,UPDATE,DELETE ON {",".join(TABLES)} TO {ROLE}')
        cur.execute(f'GRANT MAINTAIN ON serving.shopify_orders TO {ROLE}')
        cur.execute(f"ALTER ROLE {ROLE} SET statement_timeout='60s'")
        authority = quote(ROLE,safe='')+':'+quote(password,safe='')+'@'+parts.hostname
        if parts.port: authority += ':'+str(parts.port)
        writer_url = urlunsplit((parts.scheme,authority,parts.path,'sslmode=verify-full',''))
        updated = {**env,'DATABASE_URL':writer_url,'SYNC_ENABLED':'false','FULFILLMENT_HISTORY_ENABLED':'false',
                   'SHOPIFY_BRAND':'dunn_brothers','SHOPIFY_SHOP':'dunn-brothers-coffee.myshopify.com'}
        # Configure while role creation is still transactional. A failed AWS
        # request rolls back role creation; never enable the function here.
        client.update_function_configuration(FunctionName=NAME,RevisionId=cfg['RevisionId'],
                                             Environment={'Variables':updated})
        conn.commit()
        print(json.dumps({'writer_role_created':ROLE,'lambda_database_configured':True,
                          'sync_enabled':False}),flush=True)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__=='__main__': main()
