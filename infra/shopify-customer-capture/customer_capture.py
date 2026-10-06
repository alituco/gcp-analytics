"""Resumable customer/company and historical order-contact capture, without Athena."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import os
import time
import uuid

from customer_queries import CHILDREN, SINGULAR, list_query, child_query
from ingestion import Shopify, Storage, connection, parse_time, settings, stamp
from shopify_api import SafeTestError

ENTITIES = ('customers', 'orders', 'companies')


def next_window(progress, now):
    if progress.get('window'):
        return deepcopy(progress['window'])
    last = progress.get('lastWindowEnd')
    full = not last
    # A small delay avoids indexing a record while Shopify is still changing it.
    upper = stamp(now - timedelta(minutes=2))
    return {'lower': None if full else stamp(parse_time(last) - timedelta(minutes=10)),
            'upper': upper, 'after': None, 'full': full, 'count': 0}


def search(window):
    result = "updated_at:<'" + window['upper'] + "'"
    if window['lower']:
        result += " AND updated_at:>='" + window['lower'] + "'"
    return result


def query(api, document, variables):
    response = api.query(document, variables)
    # Reserve enough points for the next page instead of provoking throttles.
    cost = response.get('extensions', {}).get('cost', {})
    throttle = cost.get('throttleStatus') or {}
    available, rate = throttle.get('currentlyAvailable', 1000), throttle.get('restoreRate', 100)
    if available < 900 and rate > 0:
        time.sleep(min(10, (900 - available) / rate))
    return response['data']


def complete_record(api, entity, record):
    record = deepcopy(record)
    if not record.get('id') or not record.get('updatedAt'):
        raise SafeTestError('identity', 'INCOMPLETE_RECORD')
    parse_time(record['updatedAt'])
    for field in CHILDREN[entity]:
        seen = set()
        nodes, cursor = connection(record.get(field), seen)
        nodes = list(nodes)
        cursors = set()
        while cursor:
            if cursor in cursors:
                raise SafeTestError('identity', 'REPEATED_CHILD_CURSOR')
            cursors.add(cursor)
            parent = query(api, child_query(entity, field), {'id': record['id'], 'after': cursor}).get(SINGULAR[entity])
            if not parent or parent.get('id') != record['id'] or parent.get('updatedAt') != record['updatedAt']:
                raise SafeTestError('identity', 'PARENT_CHANGED_RETRY_PAGE')
            extra, cursor = connection(parent.get(field), seen)
            nodes.extend(extra)
        record[field] = nodes
    return record


def run_page(entity, api, storage, db, config, now, reconcile=False):
    revision, progress = db.state(entity)
    if reconcile:
        last_full = progress.get('lastFullAt')
        if not last_full or now - parse_time(last_full) < timedelta(days=30):
            return {'status': 'caught_up', 'records': 0, 'bytes': 0}
        selected = next_window({'window': progress.get('reconciliation')}, now)
    else:
        selected = next_window(progress, now)
    if not reconcile and progress.get('lastWindowEnd') and not progress.get('window') and parse_time(selected['upper']) <= parse_time(progress['lastWindowEnd']):
        return {'status': 'caught_up', 'records': 0, 'bytes': 0}
    first = 25 if entity != 'orders' else 50
    response = query(api, list_query(entity), {'first': first, 'after': selected['after'], 'filter': search(selected)})
    records, cursor = connection(response.get(entity), set())
    if cursor and cursor == selected['after']:
        raise SafeTestError('identity', 'REPEATED_PAGE_CURSOR')
    records = [complete_record(api, entity, record) for record in records]
    captured = datetime.now(timezone.utc).isoformat()
    key = (config['prefix'] + 'identity/' + entity + '/captured_date=' + now.date().isoformat()
           + '/' + str(uuid.uuid4()) + '.json.gz')
    raw = storage.put(key, {'schemaVersion': 1, 'shop': config['shop'], 'entity': entity,
        'capturedAt': captured, 'window': selected, 'complete': True, 'records': records}, compressed=True)
    progress = deepcopy(progress)
    selected['count'] += len(records)
    window_key = 'reconciliation' if reconcile else 'window'
    if cursor:
        selected['after'] = cursor
        progress[window_key] = selected
    else:
        progress.pop(window_key, None)
        if not reconcile:
            progress['lastWindowEnd'] = selected['upper']
            progress['lastWindowCount'] = selected['count']
        if selected['full']:
            progress['lastFullAt'] = selected['upper']
            progress['lastFullCount'] = selected['count']
    committed = db.publish(entity, revision, progress, records, captured, raw)
    return {'status': ('more' if cursor else 'complete') if committed else 'concurrent',
            'records': len(records) if committed else 0, 'bytes': raw['bytes']}


def run(event, context):
    if os.environ.get('CUSTOMER_CAPTURE_ENABLED') != 'true':
        raise SafeTestError('identity', 'CAPTURE_DISABLED')
    from customer_database import connect, Database
    import boto3
    config = settings()
    requested = event.get('entity')
    entities = (requested,) if requested in ENTITIES else ENTITIES
    if requested is not None and requested not in ENTITIES:
        raise SafeTestError('identity', 'INVALID_ENTITY')
    pages = event.get('maxPages', 40)
    if type(pages) is not int or not 1 <= pages <= 100:
        raise SafeTestError('identity', 'INVALID_PAGE_LIMIT')
    conn = connect(os.environ.get('CUSTOMER_DATABASE_URL', ''))
    db = Database(conn, config['shop'])
    api = Shopify(config, context)
    storage = Storage(boto3.client('s3'), config)
    summary = {'ok': True, 'mode': 'sync_customer_data', 'records': 0, 'rawBytes': 0,
               'pages': 0, 'athenaScannedBytes': 0, 'entities': {}}
    active = [(entity, False) for entity in entities]
    reconciliations = []
    try:
        for _ in range(pages):
            if not active:
                active, reconciliations = reconciliations, []
            if not active or (context and context.get_remaining_time_in_millis() < 60000):
                break
            entity, reconcile = active.pop(0)
            result = run_page(entity, api, storage, db, config, datetime.now(timezone.utc), reconcile)
            summary['records'] += result['records']
            summary['rawBytes'] += result['bytes']
            summary['pages'] += 1
            summary['entities'][entity + ('_reconciliation' if reconcile else '')] = result['status']
            if result['status'] in ('more', 'concurrent'):
                active.append((entity, reconcile))
            elif not reconcile:
                # Monthly reconciliation has its own cursor. It cannot hold up
                # the next invocation's incremental customer updates.
                reconciliations.append((entity, True))
        summary['apiRequests'] = api.calls
        summary['resumeRequired'] = bool(active or reconciliations)
        return summary
    finally:
        conn.close()
