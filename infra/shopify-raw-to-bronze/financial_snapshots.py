"""Complete dated sales histories embedded in existing order snapshots.

Raw sales agreement pages retain their original cursor provenance. Validate every
continuation before accepting an order's history; absent history stays unknown.
"""
import json
import os

from transform import identifier, money, timestamp

VERSION = 'shopify-api-bronze-athena-v4-financial'
COMBINED_VERSION = 'shopify-api-bronze-athena-v4-financial-fulfillments'
AMOUNTS = dict(total_amount='totalAmount', discount_before_tax='totalDiscountAmountBeforeTaxes',
               discount_after_tax='totalDiscountAmountAfterTaxes', tax_amount='totalTaxAmount')
EVENT_FIELDS = ('agreement_id', 'sale_id', 'happened_at', 'agreement_reason',
                'action_type', 'line_type', 'line_item_id', 'quantity', 'currency', *AMOUNTS)


def enabled():
    value = os.environ.get('FINANCIAL_HISTORY_ENABLED', 'false').lower()
    if value not in {'true', 'false'}:
        raise ValueError('FINANCIAL_HISTORY_ENABLED must be true or false')
    return value == 'true'


def has_history(manifest):
    fields = {'financialHistoryVersion', 'financialObjects', 'agreementCount', 'saleCount'}
    present = fields.intersection(manifest)
    if present and present != fields:
        raise ValueError('Incomplete financial manifest contract')
    if not present:
        return False
    if type(manifest['financialHistoryVersion']) is not int or manifest['financialHistoryVersion'] != 1:
        raise ValueError('Unsupported financial history version')
    if any(type(manifest[name]) is not int or not 0 <= manifest[name] <= 100000
           for name in ('agreementCount', 'saleCount')):
        raise ValueError('Invalid financial manifest counts')
    if not isinstance(manifest['financialObjects'], list) or len(manifest['financialObjects']) > 1000:
        raise ValueError('Invalid financial artifact inventory')
    return True


def required(value, fields, label):
    if not isinstance(value, dict) or not set(fields) <= value.keys():
        raise ValueError('Incomplete financial ' + label)


def text(value, label):
    if not isinstance(value, str) or not value:
        raise ValueError('Invalid financial ' + label)
    return value


def utc(value):
    normalized = timestamp(value)
    if normalized is None:
        raise ValueError('Financial timestamps are required')
    return normalized.replace(' ', 'T') + 'Z'


def page(connection, collection):
    required(connection, [collection, 'pageInfo'], 'connection')
    required(connection['pageInfo'], ['hasNextPage', 'endCursor'], 'page info')
    info, values = connection['pageInfo'], connection[collection]
    if type(info['hasNextPage']) is not bool or not isinstance(values, list):
        raise ValueError('Invalid financial pagination')
    cursor = text(info['endCursor'], 'next cursor') if info['hasNextPage'] else None
    if cursor and not values:
        raise ValueError('Empty continuing financial page')
    return values, cursor


def convert_histories(manifest, key, envelopes, orders):
    """Return one validated whole history per order, including explicit empties."""
    if not has_history(manifest):
        if any(env.get('kind') in {'financial_agreements', 'financial_sales'}
               or any('agreements' in node for node in
                      env.get('response', {}).get('data', {}).get('orders', {}).get('nodes', []))
               for _, env in envelopes):
            raise ValueError('Financial artifact without manifest contract')
        return {}
    parents = {order['order_id']: order for order in orders}
    states, sale_ids = {}, set()

    def add_sales(state, agreement, connection):
        nodes, after = page(connection, 'nodes')
        if after and after in agreement['sale_cursors']:
            raise ValueError('Repeated financial sale cursor')
        if after:
            agreement['sale_cursors'].add(after)
        for sale in nodes:
            required(sale, ['id', 'actionType', 'lineType', 'quantity', *AMOUNTS.values()], 'sale')
            sid = text(sale['id'], 'sale ID')
            identity = (state['order_id'], sid)
            if identity in sale_ids:
                raise ValueError('Duplicate financial sale ID')
            sale_ids.add(identity)
            quantity = sale['quantity']
            if quantity is not None and type(quantity) is not int:
                raise ValueError('Invalid financial quantity')
            for name in AMOUNTS.values():
                required(sale[name], ['shopMoney'], 'money')
                required(sale[name]['shopMoney'], ['amount', 'currencyCode'], 'shop money')
            currency = text(sale['totalAmount']['shopMoney']['currencyCode'], 'currency')
            if currency != parents[state['order_id']]['currency']:
                raise ValueError('Financial order currency mismatch')
            event = dict(agreement_id=agreement['id'], sale_id=sid,
                happened_at=agreement['happened_at'], agreement_reason=agreement['reason'],
                action_type=text(sale['actionType'], 'action'), line_type=text(sale['lineType'], 'line type'),
                line_item_id=identifier((sale.get('lineItem') or {}).get('id'), 'LineItem'),
                quantity=quantity, currency=currency, **money(sale, AMOUNTS, currency))
            if any(event[name] is None for name in AMOUNTS):
                raise ValueError('Financial sale amounts are required')
            state['events'].append(event)
        agreement['next_sale'] = after

    def add_agreements(state, connection):
        edges, after = page(connection, 'edges')
        if after and after in state['agreement_cursors']:
            raise ValueError('Repeated financial agreement cursor')
        if after:
            state['agreement_cursors'].add(after)
        for edge in edges:
            required(edge, ['cursor', 'node'], 'agreement edge')
            cursor = text(edge['cursor'], 'agreement cursor')
            if cursor in state['edge_cursors']:
                raise ValueError('Duplicate financial agreement cursor')
            state['edge_cursors'].add(cursor)
            node = edge['node']
            required(node, ['id', 'happenedAt', 'reason', 'sales'], 'agreement')
            aid = text(node['id'], 'agreement ID')
            if aid in state['agreements']:
                raise ValueError('Duplicate financial agreement ID')
            agreement = dict(id=aid, happened_at=utc(node['happenedAt']),
                reason=text(node['reason'], 'agreement reason'), before=state['previous_agreement'],
                next_sale=None, sale_cursors=set())
            state['agreements'][aid] = agreement
            add_sales(state, agreement, node['sales'])
            state['previous_agreement'] = cursor
        if after and after != state['previous_agreement']:
            raise ValueError('Inconsistent financial agreement end cursor')
        state['next_agreement'] = after

    for _, env in envelopes:
        kind = env.get('kind')
        if kind not in {'orders', 'financial_agreements', 'financial_sales'}:
            continue
        for field in ('runId', 'shop', 'apiVersion', 'windowStart', 'windowEnd', 'contractVersion'):
            if env.get(field) != manifest[field]:
                raise ValueError('Financial source identity mismatch')
        response = env.get('response')
        required(response, ['data'], 'response')
        if response.get('errors'):
            raise ValueError('GraphQL error in financial history')
        required(response['data'], ['orders'] if kind == 'orders' else ['order'], 'response data')
        nodes = response['data']['orders']['nodes'] if kind == 'orders' else [response['data']['order']]
        if not isinstance(nodes, list):
            raise ValueError('Invalid financial order collection')
        for node in nodes:
            required(node, ['id', 'updatedAt', 'agreements'], 'parent order')
            oid = identifier(node['id'], 'Order')
            if oid not in parents or timestamp(node['updatedAt']) != parents[oid]['updated_at']:
                raise ValueError('Financial parent version mismatch')
            captured_at = utc(env.get('capturedAt'))
            if timestamp(env.get('capturedAt')) < parents[oid]['captured_at']:
                raise ValueError('Financial capture predates parent snapshot')
            if kind == 'orders':
                if oid in states:
                    raise ValueError('Duplicate financial parent order')
                state = dict(order_id=oid, order_updated_at=utc(node['updatedAt']),
                    captured_at=captured_at, events=[], agreements={}, next_agreement=None,
                    previous_agreement=None, agreement_cursors=set(), edge_cursors=set())
                states[oid] = state
                add_agreements(state, node['agreements'])
                continue
            if oid not in states:
                raise ValueError('Unknown financial continuation parent')
            state = states[oid]
            state['captured_at'] = max(state['captured_at'], captured_at)
            variables = env.get('variables')
            required(variables, ['id', 'after'], 'continuation variables')
            if variables['id'] != node['id']:
                raise ValueError('Financial continuation order mismatch')
            if kind == 'financial_agreements':
                if not state['next_agreement'] or variables['after'] != state['next_agreement']:
                    raise ValueError('Financial agreement continuation cursor mismatch')
                add_agreements(state, node['agreements'])
            else:
                required(node['agreements'], ['nodes'], 'sales agreement')
                found = node['agreements']['nodes']
                if not isinstance(found, list) or len(found) != 1:
                    raise ValueError('Financial sale continuation requires one agreement')
                agreement_node = found[0]
                required(agreement_node, ['id', 'happenedAt', 'reason', 'sales'], 'sales agreement')
                agreement = state['agreements'].get(agreement_node['id'])
                if (not agreement or not agreement['next_sale']
                        or variables['after'] != agreement['next_sale']
                        or 'beforeAgreement' not in variables or variables['beforeAgreement'] != agreement['before']
                        or utc(agreement_node['happenedAt']) != agreement['happened_at']
                        or agreement_node['reason'] != agreement['reason']):
                    raise ValueError('Financial sale continuation mismatch')
                add_sales(state, agreement, agreement_node['sales'])
    if set(states) != set(parents):
        raise ValueError('Every captured order requires financial history')
    if any(state['next_agreement'] or any(a['next_sale'] for a in state['agreements'].values())
           for state in states.values()):
        raise ValueError('Financial pagination is incomplete')
    if (sum(len(state['agreements']) for state in states.values()) != manifest['agreementCount']
            or len(sale_ids) != manifest['saleCount']):
        raise ValueError('Financial source counts mismatch')
    histories = {}
    for oid, state in states.items():
        history = dict(version=1, complete=True, order_id=oid,
            order_updated_at=state['order_updated_at'], captured_at=state['captured_at'],
            agreement_count=len(state['agreements']), event_count=len(state['events']),
            events=sorted(state['events'], key=lambda event: (event['happened_at'], event['agreement_id'], event['sale_id'])))
        histories[oid] = dict(financial_history_version=1,
            financial_order_updated_at=parents[oid]['updated_at'],
            financial_captured_at=timestamp(history['captured_at']),
            financial_history_json=json.dumps(history, sort_keys=True, separators=(',', ':')))
    return histories


def attach_financials(manifest, key, envelopes, orders):
    histories = convert_histories(manifest, key, envelopes, orders)
    if not enabled():
        if has_history(manifest):
            raise ValueError('Financial manifest requires FINANCIAL_HISTORY_ENABLED=true')
        return orders
    for order in orders:
        order.update(histories.get(order['order_id'], dict(financial_history_version=None,
            financial_order_updated_at=None, financial_captured_at=None, financial_history_json=None)))
    return orders
