"""Explicit serving contract; monetary values never pass through floats."""
from datetime import datetime, date, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
import re
import json

COMMON = [(n, 'text') for n in (
    'brand_id', 'shop_domain', 'source_system', 'source_batch_id',
    'source_manifest_key', 'source_object_key')] + [
    ('schema_version', 'integer'), ('captured_at', 'timestamptz'),
    ('ingested_at', 'timestamptz'), ('order_id', 'text'), ('order_snapshot_id', 'text')]
ORDERS = COMMON + [('order_name', 'text')] + [
    (n, 'timestamptz') for n in ('created_at', 'updated_at', 'processed_at', 'cancelled_at')
] + [(n, 'text') for n in ('cancel_reason', 'financial_status', 'fulfillment_status',
                           'source_name', 'sales_channel')] + [
    ('is_test', 'boolean'), ('taxes_included', 'boolean'), ('currency', 'text'),
    ('presentment_currency', 'text')] + [(n, 'numeric(20,4)') for n in (
    'original_total', 'current_total', 'original_subtotal', 'current_subtotal',
    'original_discount', 'current_discount', 'original_tax', 'current_tax',
    'shipping_amount', 'refunded_amount')] + [('order_date', 'date')]
ITEMS = COMMON + [(n, 'text') for n in (
    'line_item_id', 'product_id', 'variant_id', 'name', 'title', 'sku',
    'product_title', 'variant_title', 'variant_sku')] + [
    ('quantity', 'bigint'), ('current_quantity', 'bigint'), ('currency', 'text')
] + [(n, 'numeric(20,4)') for n in (
    'original_unit_price', 'discounted_unit_price', 'original_line_total',
    'discounted_line_total')] + [('order_date', 'date')]

FULFILLMENT_COLUMNS = [('fulfillment_history_version', 'integer'),
                       ('fulfillment_captured_at', 'timestamptz'),
                       ('fulfillment_history', 'jsonb')]
FINANCIAL_COLUMNS = [('financial_history_version', 'integer'),
                     ('financial_order_updated_at', 'timestamptz'),
                     ('financial_captured_at', 'timestamptz'),
                     ('financial_history', 'jsonb'),
                     ('financial_first_event_date', 'date'),
                     ('financial_last_event_date', 'date')]
SOURCE_METADATA_COLUMNS = [('order_tags', 'text[]'),
                           ('source_metadata_snapshot_id', 'text'),
                           ('source_metadata_captured_at', 'timestamptz')]


def order_schema(fulfillment_enabled=False, financial_enabled=False):
    return (ORDERS + SOURCE_METADATA_COLUMNS
            + (FULFILLMENT_COLUMNS if fulfillment_enabled else [])
            + (FINANCIAL_COLUMNS if financial_enabled else []))


def decode(row, schema):
    if set(row) != {n for n, _ in schema}:
        raise ValueError('Unexpected source columns')
    out = {}
    for name, kind in schema:
        value = row[name]
        if value is not None:
            if kind.startswith('numeric'):
                value = Decimal(value)
                if not value.is_finite():
                    raise ValueError('Non-finite money')
            elif kind in ('integer', 'bigint'):
                value = int(value)
            elif kind == 'boolean':
                if value not in ('true', 'false'):
                    raise ValueError('Invalid boolean')
                value = value == 'true'
            elif kind == 'jsonb':
                value = json.loads(value)
            elif kind == 'timestamptz':
                parsed = datetime.fromisoformat(value)
                value = (parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None
                         else parsed.astimezone(timezone.utc))
            elif kind == 'date':
                value = date.fromisoformat(value)
        out[name] = value
    return out


def validate(orders, items, brand, shop):
    keys = {}
    for row in orders:
        if row['brand_id'] != brand or row['shop_domain'] != shop:
            raise ValueError('Unexpected source tenant')
        key = row['order_id']
        if not key or not row['order_snapshot_id'] or key in keys:
            raise ValueError('Missing or duplicate order key')
        # Source labels describe this business snapshot, independently of the
        # latest complete fulfillment capture. Tags are not captured upstream.
        if (row['source_metadata_snapshot_id'] != row['order_snapshot_id']
                or row['captured_at'] is None
                or row['source_metadata_captured_at'] != row['captured_at']
                or row['order_tags'] is not None):
            raise ValueError('Source metadata does not match selected order snapshot')
        keys[key] = row
    item_keys = set()
    for row in items:
        parent = keys.get(row['order_id'])
        if parent is None or any(row[n] != parent[n] for n in (
                'brand_id', 'shop_domain', 'order_snapshot_id', 'source_batch_id',
                'source_manifest_key')):
            raise ValueError('Item does not belong to selected order snapshot')
        key = (row['order_id'], row['line_item_id'])
        if not row['line_item_id'] or key in item_keys:
            raise ValueError('Missing or duplicate item key')
        item_keys.add(key)


def validate_fulfillment_history(row):
    """A null legacy value differs from a complete capture with zero fulfillments."""
    values = [row[n] for n, _ in FULFILLMENT_COLUMNS]
    if all(value is None for value in values):
        return
    history = row['fulfillment_history']
    if (row['fulfillment_history_version'] != 1 or row['fulfillment_captured_at'] is None
            or not isinstance(history, dict)
            or history.get('id') != 'gid://shopify/Order/' + row['order_id']):
        raise ValueError('Invalid fulfillment capture identity or version')

    def identifier(value, kind, seen):
        if (not isinstance(value, str) or not value.startswith('gid://shopify/' + kind + '/')
                or not value.rsplit('/', 1)[-1].isdigit() or value in seen):
            raise ValueError('Invalid or duplicate fulfillment identity')
        seen.add(value)

    def timestamp(value, nullable=False):
        if nullable and value is None:
            return
        if not isinstance(value, str) or datetime.fromisoformat(value.replace('Z', '+00:00')).tzinfo is None:
            raise ValueError('Invalid fulfillment timestamp')

    def nodes(record, field):
        connection = record.get(field)
        if (not isinstance(connection, dict) or not isinstance(connection.get('nodes'), list)
                or not isinstance(connection.get('pageInfo'), dict)
                or connection['pageInfo'].get('hasNextPage') is not False):
            raise ValueError('Incomplete fulfillment child pages')
        return connection['nodes']

    timestamp(history.get('updatedAt'))
    fulfillments, count = history.get('fulfillments'), history.get('fulfillmentsCount')
    if (not isinstance(fulfillments, list) or not isinstance(count, dict)
            or type(count.get('count')) is not int or count.get('precision') != 'EXACT'
            or count['count'] != len(fulfillments)):
        raise ValueError('Incomplete fulfillment count')
    seen_f, seen_i, seen_e = set(), set(), set()
    for f in fulfillments:
        if not isinstance(f, dict):
            raise ValueError('Invalid fulfillment record')
        identifier(f.get('id'), 'Fulfillment', seen_f)
        if not isinstance(f.get('status'), str) or not f['status']:
            raise ValueError('Invalid fulfillment status')
        if 'displayStatus' not in f or (f['displayStatus'] is not None and not isinstance(f['displayStatus'], str)):
            raise ValueError('Missing fulfillment display status')
        for field in ('createdAt', 'updatedAt', 'inTransitAt', 'deliveredAt', 'estimatedDeliveryAt'):
            if field not in f:
                raise ValueError('Missing fulfillment date')
            timestamp(f[field], field not in ('createdAt', 'updatedAt'))
        if type(f.get('totalQuantity')) is not int or f['totalQuantity'] < 0:
            raise ValueError('Invalid fulfillment quantity')
        tracking = f.get('trackingInfo')
        if not isinstance(tracking, list) or any(not isinstance(t, dict) or
                any(k not in t or (t[k] is not None and not isinstance(t[k], str))
                    for k in ('company', 'number', 'url')) for t in tracking):
            raise ValueError('Invalid fulfillment tracking')
        quantity = 0
        for item in nodes(f, 'fulfillmentLineItems'):
            if not isinstance(item, dict):
                raise ValueError('Invalid fulfillment item')
            identifier(item.get('id'), 'FulfillmentLineItem', seen_i)
            identifier((item.get('lineItem') or {}).get('id'), 'LineItem', set())
            if type(item.get('quantity')) is not int or item['quantity'] < 0:
                raise ValueError('Invalid fulfillment item quantity')
            quantity += item['quantity']
        if quantity != f['totalQuantity']:
            raise ValueError('Fulfillment quantity mismatch')
        for event in nodes(f, 'events'):
            if not isinstance(event, dict):
                raise ValueError('Invalid fulfillment event')
            identifier(event.get('id'), 'FulfillmentEvent', seen_e)
            if not isinstance(event.get('status'), str) or not event['status']:
                raise ValueError('Invalid fulfillment event status')
            for field in ('happenedAt', 'createdAt', 'estimatedDeliveryAt'):
                if field not in event:
                    raise ValueError('Missing fulfillment event date')
                timestamp(event[field], field == 'estimatedDeliveryAt')


def validate_financial_history(row):
    """Validate one whole capture, then derive indexed event dates in store time.

    A complete older-parent capture is retained but remains visibly stale through
    financial_order_updated_at. Never turn missing history into an empty ledger.
    """
    values = [row[n] for n, _ in FINANCIAL_COLUMNS[:4]]
    if all(value is None for value in values):
        if any(row.get(n) is not None for n, _ in FINANCIAL_COLUMNS[4:]):
            raise ValueError('Financial dates without a complete capture')
        return
    history = row['financial_history']
    if (type(row['financial_history_version']) is not int or row['financial_history_version'] != 1
            or not isinstance(history, dict) or type(history.get('version')) is not int
            or history['version'] != 1
            or history.get('complete') is not True
            or not isinstance(history.get('order_id'), str) or not history['order_id'].isdigit()
            or history['order_id'] != row['order_id']):
        raise ValueError('Invalid financial capture identity or version')

    def timestamp(value):
        if not isinstance(value, str):
            raise ValueError('Invalid financial timestamp')
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if result.tzinfo is None:
            raise ValueError('Invalid financial timestamp')
        return result.astimezone(timezone.utc)

    if (timestamp(history.get('order_updated_at')) != row['financial_order_updated_at']
            or timestamp(history.get('captured_at')) != row['financial_captured_at']):
        raise ValueError('Financial capture timestamps do not match provenance')
    if (not isinstance(row['updated_at'], datetime)
            or row['financial_order_updated_at'] > row['updated_at']):
        raise ValueError('Financial capture is ahead of the selected parent')
    events = history.get('events')
    if (not isinstance(events, list) or type(history.get('event_count')) is not int
            or history['event_count'] != len(events)
            or type(history.get('agreement_count')) is not int
            or history['agreement_count'] < 0):
        raise ValueError('Incomplete financial event count')
    seen, agreements, dates = set(), {}, []
    decimal_pattern = re.compile(r'^-?\d+(?:\.\d{1,4})?$')
    for event in events:
        if not isinstance(event, dict):
            raise ValueError('Invalid financial event')
        sale_id, agreement_id = event.get('sale_id'), event.get('agreement_id')
        for value in (sale_id, agreement_id):
            if (not isinstance(value, str) or not value.startswith('gid://shopify/')
                    or not value.rsplit('/', 1)[-1].isdigit()):
                raise ValueError('Invalid financial event identity')
        if sale_id in seen:
            raise ValueError('Duplicate financial sale')
        seen.add(sale_id)
        happened = timestamp(event.get('happened_at'))
        reason = event.get('agreement_reason')
        if not isinstance(reason, str) or not reason:
            raise ValueError('Invalid financial agreement reason')
        metadata = (happened, reason)
        if agreements.setdefault(agreement_id, metadata) != metadata:
            raise ValueError('Financial agreement metadata changed within capture')
        for field in ('action_type', 'line_type'):
            if not isinstance(event.get(field), str) or not event[field]:
                raise ValueError('Invalid financial event type')
        line_id = event.get('line_item_id')
        if line_id is not None and (not isinstance(line_id, str) or not line_id.isdigit()):
            raise ValueError('Invalid financial line item identity')
        quantity = event.get('quantity')
        if quantity is not None and type(quantity) is not int:
            raise ValueError('Invalid financial event quantity')
        if event.get('currency') != row['currency']:
            raise ValueError('Financial event currency does not match order')
        for field in ('total_amount', 'discount_before_tax', 'discount_after_tax', 'tax_amount'):
            value = event.get(field)
            if not isinstance(value, str) or not decimal_pattern.fullmatch(value):
                raise ValueError('Invalid signed financial amount')
            amount = Decimal(value)
            if not amount.is_finite() or abs(amount) >= Decimal('10000000000000000'):
                raise ValueError('Financial amount exceeds decimal(20,4)')
        dates.append(happened.astimezone(ZoneInfo('America/Chicago')).date())
    if len(agreements) > history['agreement_count']:
        raise ValueError('Incomplete financial agreement count')
    row['financial_first_event_date'] = min(dates) if dates else None
    row['financial_last_event_date'] = max(dates) if dates else None
