"""Complete fulfillment snapshots. Missing collections are never interpreted as empty."""
import json
import os

from transform import identifier, timestamp

VERSION = 'shopify-api-bronze-athena-v3-fulfillments'
COUNTS = ('fulfillmentOrderCount', 'fulfillmentCount',
          'fulfillmentLineItemCount', 'fulfillmentEventCount')


def enabled():
    value = os.environ.get('FULFILLMENT_HISTORY_ENABLED', 'false').lower()
    if value not in {'true', 'false'}:
        raise ValueError('FULFILLMENT_HISTORY_ENABLED must be true or false')
    return value == 'true'


def has_history(manifest):
    fields = {'fulfillmentHistoryVersion', 'fulfillmentObjects', *COUNTS}
    present = fields.intersection(manifest)
    if present and present != fields:
        raise ValueError('Incomplete fulfillment manifest contract')
    if not present:
        return False
    if type(manifest['fulfillmentHistoryVersion']) is not int or manifest['fulfillmentHistoryVersion'] != 1:
        raise ValueError('Unsupported fulfillment history version')
    if any(type(manifest[n]) is not int or not 0 <= manifest[n] <= 100000 for n in COUNTS):
        raise ValueError('Invalid fulfillment manifest counts')
    if manifest['fulfillmentOrderCount'] != manifest['orderCount']:
        raise ValueError('Every captured order requires explicit fulfillment history')
    if not isinstance(manifest['fulfillmentObjects'], list) or len(manifest['fulfillmentObjects']) != manifest['orderCount']:
        raise ValueError('Every captured order requires one fulfillment artifact')
    return True


def required(value, fields, description):
    if not isinstance(value, dict) or not set(fields) <= value.keys():
        raise ValueError('Incomplete ' + description)


def text(value, description, nullable=False):
    if value is None and nullable:
        return None
    if not isinstance(value, str) or not value:
        raise ValueError('Invalid ' + description)
    return value


def quantity(value):
    if type(value) is not int or value < 0:
        raise ValueError('Invalid fulfillment quantity')
    return value


def nodes(connection):
    required(connection, ['nodes', 'pageInfo'], 'fulfillment connection')
    required(connection['pageInfo'], ['hasNextPage'], 'fulfillment page info')
    if connection['pageInfo']['hasNextPage'] is not False or not isinstance(connection['nodes'], list):
        raise ValueError('Fulfillment collection is not complete')
    return connection['nodes']


def convert_fulfillments(manifest, key, envelopes, orders, order_items):
    result = {}
    total_counts = [0, 0, 0, 0]
    if not has_history(manifest):
        if any(env.get('kind') == 'fulfillment_history' for _, env in envelopes):
            raise ValueError('Fulfillment artifact without manifest contract')
        return result
    parents = {order['order_id']: order for order in orders}
    line_ids = {(item['order_id'], item['line_item_id']) for item in order_items}
    captured, fulfillment_ids, item_ids, event_ids = set(), set(), set(), set()
    for obj_key, env in envelopes:
        if env.get('kind') != 'fulfillment_history':
            continue
        for field in ('runId', 'shop', 'apiVersion', 'windowStart', 'windowEnd', 'contractVersion'):
            if env.get(field) != manifest[field]:
                raise ValueError('Fulfillment source identity mismatch')
        if env.get('fulfillmentHistoryVersion') != 1 or env.get('fulfillmentCaptureComplete') is not True:
            raise ValueError('Fulfillment capture not complete')
        response = env.get('response', {})
        if response.get('errors'):
            raise ValueError('GraphQL error in fulfillment history')
        order = response.get('data', {}).get('order')
        required(order, ['id', 'updatedAt', 'fulfillments', 'fulfillmentsCount', 'displayFulfillmentStatus'], 'fulfillment order')
        oid = identifier(order['id'], 'Order')
        if oid not in parents or oid in captured:
            raise ValueError('Duplicate or unknown fulfillment parent order')
        parent = parents[oid]
        if timestamp(order['updatedAt']) != parent['updated_at'] or order['displayFulfillmentStatus'] != parent['fulfillment_status']:
            raise ValueError('Fulfillment parent order version mismatch')
        captured.add(oid)
        count = order['fulfillmentsCount']
        required(count, ['count', 'precision'], 'fulfillment exact count')
        if (not isinstance(order['fulfillments'], list) or count['precision'] != 'EXACT'
                or type(count['count']) is not int or count['count'] != len(order['fulfillments'])):
            raise ValueError('Fulfillment count is not exact or collection incomplete')
        captured_at = timestamp(env['capturedAt'])
        if captured_at < parent['captured_at']:
            raise ValueError('Fulfillment capture predates order snapshot')
        counts = [0, 0, 0]
        for fulfillment in order['fulfillments']:
            required(fulfillment, ['id', 'status', 'displayStatus', 'createdAt', 'updatedAt',
                'inTransitAt', 'deliveredAt', 'estimatedDeliveryAt', 'totalQuantity',
                'trackingInfo', 'fulfillmentLineItems', 'events'], 'fulfillment')
            fid = identifier(fulfillment['id'], 'Fulfillment')
            if fid is None or fid in fulfillment_ids:
                raise ValueError('Duplicate or missing fulfillment ID')
            fulfillment_ids.add(fid)
            if 'order' in fulfillment and (fulfillment.get('order') or {}).get('id') != order['id']:
                raise ValueError('Fulfillment belongs to another order')
            tracking = fulfillment['trackingInfo']
            if not isinstance(tracking, list):
                raise ValueError('Invalid tracking information')
            for entry in tracking:
                required(entry, ['company', 'number', 'url'], 'tracking entry')
                if any(entry[n] is not None and not isinstance(entry[n], str) for n in ('company', 'number', 'url')):
                    raise ValueError('Invalid tracking information')
            dates = {snake: timestamp(fulfillment[camel]) for snake, camel in (
                ('created_at', 'createdAt'), ('updated_at', 'updatedAt'), ('in_transit_at', 'inTransitAt'),
                ('delivered_at', 'deliveredAt'), ('estimated_delivery_at', 'estimatedDeliveryAt'))}
            if not dates['created_at'] or not dates['updated_at']:
                raise ValueError('Fulfillment timestamps required')
            text(fulfillment['status'], 'fulfillment status')
            text(fulfillment['displayStatus'], 'display status', nullable=True)
            quantity(fulfillment['totalQuantity'])
            counts[0] += 1
            fulfillment_lines = nodes(fulfillment['fulfillmentLineItems'])
            if sum(quantity(line.get('quantity')) for line in fulfillment_lines) != fulfillment['totalQuantity']:
                raise ValueError('Fulfillment quantities mismatch')
            for line in fulfillment_lines:
                required(line, ['id', 'quantity', 'lineItem'], 'fulfillment line item')
                lid = identifier(line['id'], 'FulfillmentLineItem')
                required(line['lineItem'], ['id'], 'fulfillment order line link')
                order_lid = identifier(line['lineItem']['id'], 'LineItem')
                if lid is None or lid in item_ids or (oid, order_lid) not in line_ids:
                    raise ValueError('Duplicate or unknown fulfillment line item')
                item_ids.add(lid)
                quantity(line['quantity'])
                counts[1] += 1
            for event in nodes(fulfillment['events']):
                required(event, ['id', 'status', 'happenedAt', 'createdAt', 'estimatedDeliveryAt'], 'fulfillment event')
                eid = identifier(event['id'], 'FulfillmentEvent')
                if eid is None or eid in event_ids:
                    raise ValueError('Duplicate or missing fulfillment event ID')
                event_ids.add(eid)
                if event['happenedAt'] is None or event['createdAt'] is None:
                    raise ValueError('Fulfillment event timestamps required')
                text(event['status'], 'event status')
                for field in ('happenedAt', 'createdAt', 'estimatedDeliveryAt'):
                    timestamp(event[field])
                counts[2] += 1
        result[oid] = dict(fulfillment_history_version=1, fulfillment_captured_at=captured_at,
            fulfillment_history_json=json.dumps(order, sort_keys=True, separators=(',', ':')))
        for i, count in enumerate([1] + counts):
            total_counts[i] += count
    if captured != set(parents) or any(actual != manifest[count] for actual, count in zip(total_counts, COUNTS)):
        raise ValueError('Fulfillment source counts mismatch')
    return result


def attach_fulfillments(manifest, key, envelopes, orders, order_items):
    """Populate only existing order rows; null means no collected history, never zero."""
    histories = convert_fulfillments(manifest, key, envelopes, orders, order_items)
    if not enabled():
        if histories or has_history(manifest):
            raise ValueError('Fulfillment manifest requires FULFILLMENT_HISTORY_ENABLED=true')
        return orders
    for order in orders:
        order.update(histories.get(order['order_id'], dict(fulfillment_history_version=None,
                     fulfillment_captured_at=None, fulfillment_history_json=None)))
    return orders
