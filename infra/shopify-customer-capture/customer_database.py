"""Restricted Neon writer. Each page and its checkpoint commit atomically."""
import json
import ssl
from urllib.parse import unquote, urlsplit

TABLES = {'customers': 'customers', 'orders': 'order_contacts', 'companies': 'companies'}


def connect(url):
    import pg8000.dbapi
    p = urlsplit(url)
    if p.scheme not in ('postgres', 'postgresql') or not p.hostname or not p.username:
        raise ValueError('Invalid identity database configuration')
    return pg8000.dbapi.connect(user=unquote(p.username), password=unquote(p.password or ''),
        host=p.hostname, port=p.port or 5432, database=unquote(p.path.lstrip('/')),
        ssl_context=ssl.create_default_context(), timeout=30)


class Database:
    def __init__(self, conn, shop):
        self.conn, self.shop = conn, shop

    def state(self, entity):
        cur = self.conn.cursor()
        cur.execute('SELECT revision,progress FROM shopify_identity.sync_state WHERE shop_domain=%s AND entity=%s',
                    (self.shop, entity))
        row = cur.fetchone()
        self.conn.commit()
        return (row[0], row[1]) if row else (0, {})

    def publish(self, entity, revision, progress, records, captured_at, raw):
        table = TABLES[entity]
        cur = self.conn.cursor()
        try:
            cur.execute("SET LOCAL statement_timeout='20s'")
            cur.execute('INSERT INTO shopify_identity.sync_state(shop_domain,entity) VALUES(%s,%s) ON CONFLICT DO NOTHING',
                        (self.shop, entity))
            cur.execute('SELECT revision FROM shopify_identity.sync_state WHERE shop_domain=%s AND entity=%s FOR UPDATE',
                        (self.shop, entity))
            if cur.fetchone()[0] != revision:
                self.conn.rollback()
                return False  # Another invocation committed this page first.
            rows = []
            for record in records:
                customer = record.get('customer') or {}
                rows.append(dict(shop_domain=self.shop, entity_id=record['id'],
                    source_updated_at=record['updatedAt'], captured_at=captured_at,
                    customer_id=record['id'] if entity == 'customers' else customer.get('id'),
                    payload=record, schema_version=1, raw_key=raw['key'], raw_sha256=raw['sha256']))
            cur.execute(f'''INSERT INTO shopify_identity.{table} AS t
                SELECT * FROM jsonb_populate_recordset(NULL::shopify_identity.{table},%s::jsonb)
                ON CONFLICT(shop_domain,entity_id) DO UPDATE SET
                source_updated_at=EXCLUDED.source_updated_at,captured_at=EXCLUDED.captured_at,
                customer_id=EXCLUDED.customer_id,payload=EXCLUDED.payload,
                schema_version=EXCLUDED.schema_version,raw_key=EXCLUDED.raw_key,raw_sha256=EXCLUDED.raw_sha256
                WHERE (EXCLUDED.source_updated_at,EXCLUDED.captured_at) >= (t.source_updated_at,t.captured_at)''',
                (json.dumps(rows, allow_nan=False),))
            cur.execute('''UPDATE shopify_identity.sync_state SET revision=revision+1,
                progress=%s::jsonb,last_page_at=now() WHERE shop_domain=%s AND entity=%s''',
                (json.dumps(progress), self.shop, entity))
            self.conn.commit()
            return True
        except Exception:
            self.conn.rollback()
            raise
