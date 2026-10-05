"""Normalize every saved agreement/sale, preserving signed amounts and dates.

Financial pages are a historical-only extension. Missing histories are not zero
adjustments and must not be described as complete incremental event coverage.
"""
import hashlib
from transform import SHOP, timestamp, money, identifier

EVENTS = 'shopify_api_sales_event_snapshots_v1'
EVENT_SCHEMA = [
    ('brand_id','string'), ('shop_domain','string'), ('source_system','string'),
    ('source_batch_id','string'), ('source_manifest_key','string'), ('source_object_key','string'),
    ('order_id','string'), ('order_snapshot_id','string'), ('order_updated_at','timestamp'),
    ('snapshot_captured_at','timestamp'), ('ingested_at','timestamp'),
    ('agreement_id','string'), ('sale_id','string'), ('happened_at','timestamp'),
    ('agreement_reason','string'), ('action_type','string'), ('line_type','string'),
    ('line_item_id','string'), ('quantity','bigint'), ('currency','string'),
    ('total_amount','decimal(20,4)'), ('discount_before_tax','decimal(20,4)'),
    ('discount_after_tax','decimal(20,4)'), ('tax_amount','decimal(20,4)'),
]
AMOUNTS = dict(total_amount='totalAmount', discount_before_tax='totalDiscountAmountBeforeTaxes',
               discount_after_tax='totalDiscountAmountAfterTaxes', tax_amount='totalTaxAmount')


def convert_events(manifest, key, pages, now):
    if manifest.get('financialHistoryVersion') != 1: raise ValueError('No complete financial contract')
    orders, agreements, sale_ids, rows = {}, {}, set(), []
    for obj_key, env in pages:
        for field in ('runId','shop','apiVersion','windowStart','windowEnd','contractVersion'):
            if env[field] != manifest[field]: raise ValueError('Financial source identity mismatch')
        data=env['response']['data']; kind=env['kind']
        nodes=data['orders']['nodes'] if kind=='orders' else [data['order']]
        for order in nodes:
            oid=identifier(order['id'],'Order')
            if kind=='orders':
                if oid in orders: raise ValueError('Duplicate financial parent order')
                orders[oid]=dict(updated=order['updatedAt'], captured=env['capturedAt'])
            if oid not in orders or order['updatedAt']!=orders[oid]['updated']:
                raise ValueError('Financial parent version mismatch')
            if kind=='line_items': continue
            connection=order['agreements']
            values=connection['nodes'] if kind=='financial_sales' else [e['node'] for e in connection['edges']]
            for agreement in values:
                aid=agreement['id']; identity=(oid,aid)
                metadata=(agreement['happenedAt'],agreement['reason'])
                if kind=='financial_sales':
                    if agreements.get(identity)!=metadata: raise ValueError('Financial continuation mismatch')
                else:
                    if identity in agreements: raise ValueError('Duplicate financial agreement')
                    agreements[identity]=metadata
                for sale in agreement['sales']['nodes']:
                    sid=sale['id']; ident=(oid,aid,sid)
                    if ident in sale_ids: raise ValueError('Duplicate sale')
                    sale_ids.add(ident)
                    currency=sale['totalAmount']['shopMoney']['currencyCode']
                    rows.append(dict(brand_id='dunn_brothers',shop_domain=SHOP,source_system='shopify_api',
                        source_batch_id=manifest['runId'],source_manifest_key=key,source_object_key=obj_key,
                        order_id=oid,order_snapshot_id=hashlib.sha256(f'{SHOP}|{manifest["runId"]}|{oid}'.encode()).hexdigest(),
                        order_updated_at=timestamp(order['updatedAt']),snapshot_captured_at=timestamp(orders[oid]['captured']),
                        ingested_at=now,agreement_id=aid,sale_id=sid,happened_at=timestamp(agreement['happenedAt']),
                        agreement_reason=agreement['reason'],action_type=sale['actionType'],line_type=sale['lineType'],
                        line_item_id=identifier((sale.get('lineItem') or {}).get('id'),'LineItem'),
                        quantity=sale.get('quantity'),currency=currency,**money(sale,AMOUNTS,currency)))
    for actual, field in [(len(orders),'orderCount'),(len(agreements),'agreementCount'),(len(rows),'saleCount')]:
        if actual!=manifest[field]: raise ValueError('Financial count mismatch: '+field)
    return rows
