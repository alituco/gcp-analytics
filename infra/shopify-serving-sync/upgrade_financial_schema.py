"""Apply the additive order-column migration to an explicitly selected existing DB.

No IAM, PostgreSQL grant, credential, Lambda configuration or schedule changes.
Run only for an approved migration; a preview checks identity/catalog without DDL.
"""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit

from database import connect
from deploy import ACCOUNT, REGION

EXPECTED = {'financial_history_version': 'integer',
            'financial_order_updated_at': 'timestamp with time zone',
            'financial_captured_at': 'timestamp with time zone',
            'financial_history': 'jsonb',
            'financial_first_event_date': 'date',
            'financial_last_event_date': 'date'}
MIGRATION = Path(__file__).resolve().parents[2] / 'gcp-backend/src/migrations/0053_shopify_financial_history.sql'


def inspect(cur):
    cur.execute("SELECT to_regclass('serving.shopify_orders')")
    if not cur.fetchone()[0]:
        raise ValueError('Existing Shopify orders table required')
    cur.execute("""SELECT column_name,data_type FROM information_schema.columns
      WHERE table_schema='serving' AND table_name='shopify_orders'
      AND column_name IN ('financial_history_version','financial_order_updated_at',
        'financial_captured_at','financial_history','financial_first_event_date','financial_last_event_date')""")
    found = dict(cur.fetchall())
    if any(EXPECTED[key] != value for key, value in found.items()):
        raise ValueError('Existing financial column has an incompatible type')
    return found


def apply_migration(conn):
    cur = conn.cursor()
    cur.execute("SET LOCAL lock_timeout='5s'")
    cur.execute("SET LOCAL statement_timeout='30s'")
    inspect(cur)
    # The operator owns a single transaction including post-DDL verification.
    sql = MIGRATION.read_text().replace('BEGIN;', '').replace('COMMIT;', '')
    cur.execute(sql)
    if inspect(cur) != EXPECTED:
        raise ValueError('Financial schema verification failed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--expected-host', required=True)
    parser.add_argument('--profile', default='dev')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--allow-production', action='store_true')
    args = parser.parse_args()
    if args.apply and not args.allow_production:
        parser.error('--allow-production is required with --apply')
    import boto3
    from dotenv import dotenv_values
    if boto3.Session(profile_name=args.profile, region_name=REGION).client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    url = dotenv_values(args.env_file, interpolate=False).get('DATABASE_URL')
    if not url or urlsplit(url).hostname != args.expected_host:
        raise ValueError('Database host does not match explicit target')
    conn = connect(url)
    try:
        existing = inspect(conn.cursor())
        if args.apply:
            apply_migration(conn)
            conn.commit()
        else:
            conn.rollback()
        print(json.dumps({'status': 'applied' if args.apply else 'preview',
                          'migration': MIGRATION.name,
                          'columns_to_add': sorted(set(EXPECTED) - set(existing)),
                          'new_tables': 0, 'permission_changes': 0}))
    except Exception:
        conn.rollback()
        raise RuntimeError('Financial migration failed; transaction rolled back') from None
    finally:
        conn.close()


if __name__ == '__main__':
    main()
