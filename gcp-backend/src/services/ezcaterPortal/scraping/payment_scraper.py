"""Read-only portal financial extraction; no HTML parsing or browser required.

The report-generation mutation only creates a downloadable report, never changes orders.
Artifacts contain customer/business data: store locally with owner-only permissions.
"""
import datetime as dt
from decimal import Decimal
import io
import json
import os
from pathlib import Path
import posixpath
import re
import uuid
import zipfile
import xml.etree.ElementTree as ET

PAYMENTS = '''query PortalFinancialPayments($date: [Date!], $offset: Int!) {
 me { catererAccount { billing { vendorPayments(offset: $offset, limit: 50,
 orderBy: {field: SENT_ON, direction: DESC}, expectedExecutionDate: $date) {
 totalCount edges { node { id amount name sentOn startDate endDate recipientId } }
 } } } } }'''
PAYMENT = '''query PortalPaymentOrders($id: ID!, $offset: Int!) {
 me { catererAccount { billing { vendorPayment(id: $id) {
 id amount name sentOn startDate endDate recipientId paymentMethod processedBy
 vendorPaymentItems(limit: 50, offset: $offset, orderBy: {direction: ASC, field: EVENT_AT}) {
 totalCount edges { node { id amountPaid order { id orderNumber uuid } } }
 } } } } } }'''
# Request a sentinel level after the supported modifier depth, so deeper data fails
# visibly instead of silently dropping modifiers. No credentials or card fields.
def modifier_fields(depth):
    fields = 'id groupId groupName name supplierProductId quantity price { subunits }'
    return fields + ' modifiers { ' + (modifier_fields(depth - 1) if depth else 'id') + ' }'

ORDER = '''query PortalFinancialOrder($id: ID!) { me { catererAccount { order(id: $id) {
 id uuid orderNumber formattedOrderNumber submittedAt orderSourceType isCancelled
 caterer { id nickname storeNumber }
 event { id timestamp timeZoneIdentifier orderType headcount
 address { id name street street2 city state zip deliveryInstructions driverAskFor prettyPhone } }
 orderCustomer { id firstName lastName email phone }
 catererWorkflowState { status externalOrderNumber deliveryStatus }
 catererCart { id productCatalog
 foodLineItems { uuid name price priceCents quantity total size itemType specialInstructions
 noteToCaterer vegetarianQuantity individualWrapStatus modifiers { MODIFIER_FIELDS } }
 orderItems { id name price quantity size sizeLabel total specialInstructions noteToCaterer
 vegetarianQuantity menuItem { id description individualWrapStatus }
 orderItemOptions { id catererLabel
 orderItemChoices: itemChoices(customerViewableOnly: false) {
 id effectiveQuantity name price subQuantityPercentage } } }
 tableware { id specialInstructions tablewareChoices { id isIncluded name } }
 lineItems { id name amount percentValue percentType type }
 tip { amount } customerTip { amount }
 totals { id catererTotalDue subTotal total isTaxExempt pricePerHead customerTotalDue { subunits } }
 }
 } } } }'''.replace('MODIFIER_FIELDS', modifier_fields(5))

def identifier(value):
    value = str(value)
    if not re.fullmatch(r'[0-9]{1,20}', value):
        raise RuntimeError('Invalid portal identifier.')
    return value

def order_key(value):
    return re.sub(r'[^A-Z0-9]', '', str(value or '').upper())

def money(value):
    if value is None or value == '': raise RuntimeError('A required financial amount is missing.')
    d = Decimal(str(value))
    if not d.is_finite():
        raise RuntimeError('An unexpected financial amount needs review.')
    cent = d.quantize(Decimal('.01'))
    if d != cent:
        # JSON numbers can contain binary-float arithmetic noise (for example,
        # 1.759999999999998). Only floats within one billionth of a dollar of an
        # exact cent qualify; workbook decimal strings remain exact. Callers use
        # this value for comparison/sums only, preserving the original raw amount.
        if isinstance(value, float) and abs(d - cent) <= Decimal('0.000000001'):
            return cent
        raise RuntimeError('An unexpected financial amount needs review.')
    return d

def collect(fetch):
    """Offset pagination with cardinality/duplicate guards; never accept a partial list."""
    nodes, seen, count = [], set(), None
    while True:
        page = fetch(len(nodes))
        if count is None: count = page['totalCount']
        if count != page['totalCount']: raise RuntimeError('Source list changed during extraction. Retry.')
        batch = [edge['node'] for edge in page['edges']]
        for node in batch:
            key = identifier(node['id'])
            if key in seen: raise RuntimeError('Source pagination repeated a record. Retry.')
            seen.add(key); nodes.append(node)
        if len(nodes) == count: return nodes
        if not batch or len(nodes) > count: raise RuntimeError('Incomplete source pagination. Retry.')

def list_payments(portal, date):
    dt.date.fromisoformat(date)
    return collect(lambda offset: portal.graphql(PAYMENTS, {'date': [date], 'offset': offset})
                   ['me']['catererAccount']['billing']['vendorPayments'])

def workbook_rows(raw):
    """Preserve every XLSX column; cached cell values only, never execute formulas."""
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(x.file_size for x in z.infolist()) > 100 * 1024 * 1024 or z.testzip():
            raise RuntimeError('Invalid or oversized workbook.')
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        props = wb.find('s:workbookPr', ns)
        epoch = dt.datetime(1904, 1, 1) if props is not None and props.get('date1904') in ('1', 'true') else dt.datetime(1899, 12, 30)
        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            shared = [''.join(x.itertext()) for x in ET.fromstring(z.read('xl/sharedStrings.xml'))]
        rels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
        sheets = {}
        for sheet in wb.findall('s:sheets/s:sheet', ns):
            target = rels[sheet.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')]
            member = target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/' + target)
            if not member.startswith('xl/') or '..' in member.split('/'):
                raise RuntimeError('Unexpected workbook worksheet path.')
            rows = []
            for row in ET.fromstring(z.read(member)).findall('s:sheetData/s:row', ns):
                cells = {}
                for cell in row.findall('s:c', ns):
                    col = re.match(r'[A-Z]+', cell.get('r', '')).group()
                    index = 0
                    for c in col: index = index * 26 + ord(c) - 64
                    v = cell.find('s:v', ns)
                    value = v.text if v is not None else None
                    if cell.get('t') == 's' and value is not None: value = shared[int(value)]
                    elif cell.get('t') == 'inlineStr': value = ''.join(cell.find('s:is', ns).itertext())
                    elif cell.get('t') == 'e': raise RuntimeError('Workbook contains an error cell.')
                    if cell.find('s:f', ns) is not None and value is None:
                        raise RuntimeError('Workbook formula has no cached value.')
                    cells[index - 1] = value
                if any(v is not None for v in cells.values()): rows.append(cells)
            if not rows: sheets[sheet.get('name')] = []; continue
            headers = rows.pop(0)
            if len(set(headers.values())) != len(headers) or any(not h for h in headers.values()):
                raise RuntimeError('Workbook has invalid column headers.')
            records = []
            for cells in rows:
                if any(cells[i] not in (None, '') for i in set(cells) - set(headers)):
                    raise RuntimeError('Workbook has values beyond its headers.')
                record = {h: cells.get(i) for i, h in headers.items()}
                for field in ('Event Date', 'Submitted At', 'Transaction Date'):
                    value = record.get(field)
                    if value and re.fullmatch(r'\d+(\.\d+)?', value):
                        record[field] = (epoch + dt.timedelta(days=float(value))).isoformat()
                records.append(record)
            sheets[sheet.get('name')] = records
        if 'Order Data' not in sheets and 'Ad Spend Data' not in sheets:
            raise RuntimeError('Expected payment workbook sheets are missing.')
        return sheets

def check_modifiers(order):
    def visit(items, depth):
        for item in items:
            if depth == 0 and item.get('modifiers'):
                raise RuntimeError('Order modifiers exceed the supported nesting depth.')
            visit(item.get('modifiers') or [], depth - 1)
    items = order['catererCart'].get('foodLineItems')
    if items is None:
        items = []
    if not isinstance(items, list):
        raise RuntimeError('Unexpected food item collection needs review.')
    for item in items:
        visit(item.get('modifiers') or [], 5)

def has_food_items(order):
    """Keep both native cart representations; fee/tax lineItems are not food.

    Classic carts expose food through orderItems and their choices through
    orderItemOptions. Menuevo/older captures use foodLineItems and modifiers.
    Neither source is synthesized from the other or from previous captures.
    """
    cart = order['catererCart']
    for field in ('foodLineItems', 'orderItems'):
        items = cart.get(field)
        if items is not None and not isinstance(items, list):
            raise RuntimeError('Unexpected food item collection needs review.')
        identity = 'uuid' if field == 'foodLineItems' else 'id'
        if items and any(not isinstance(item, dict) or
                         not isinstance(item.get(identity), str) or not item[identity].strip()
                         for item in items):
            raise RuntimeError('Incomplete food item identity needs review.')
    return bool(cart.get('foodLineItems') or cart.get('orderItems'))

def reconcile(payment, entries, sheets):
    rows = [r for r in sheets.get('Order Data', []) if order_key(r.get('Order Number')) not in ('', 'TOTAL')]
    by_number = {}
    for row in rows:
        key = order_key(row['Order Number'])
        if key in by_number: raise RuntimeError('Repeated workbook order number needs manual review.')
        by_number[key] = row
    seen, warnings, payout_warnings = set(), [], []
    for entry in entries:
        key = order_key(entry['order']['orderNumber'])
        if not key or key in seen or key not in by_number:
            raise RuntimeError('Payment orders and workbook rows do not match uniquely.')
        seen.add(key)
        entry['paymentFinancials'] = by_number[key]
        if money(entry['amountPaid']) != money(by_number[key]['Caterer Total Due']):
            payout_warnings.append('Workbook and payment amount differ for payment item ' + entry['id'])
    if seen != set(by_number): raise RuntimeError('Workbook contains unmatched orders.')
    order_total = sum((money(e['amountPaid']) for e in entries), Decimal(0))
    # Report's last row is its summary; do not add it a second time.
    ad_rows = [r for r in sheets.get('Ad Spend Data', []) if str(r.get('Store Number') or '').strip().upper() != 'TOTAL'
               and str(r.get('Charge Type') or '').strip()]
    ad_total = sum((money(r['Total']) for r in ad_rows), Decimal(0))
    delta = order_total + ad_total - money(payment['amount'])
    if delta: payout_warnings.append('Order payouts plus advertising do not equal the payment.')
    return {'status': 'needs_review' if warnings else 'matched', 'orderCount': len(entries),
            'orderPayoutTotal': format(order_total, '.2f'), 'advertisingTotal': format(ad_total, '.2f'),
            'paymentAmount': format(money(payment['amount']), '.2f'), 'difference': format(delta, '.2f'), 'warnings': warnings,
            'payoutWarnings': payout_warnings, 'sourceSheets': list(sheets)}

def write_private(path, value):
    raw = value if isinstance(value, bytes) else (json.dumps(value, indent=2) + '\n').encode()
    with open(path, 'xb') as f:
        os.chmod(path, 0o600); f.write(raw)

def scrape_payment(portal, payment_id, output):
    payment_id = identifier(payment_id)
    if portal.state.get('status') != 'connected': raise RuntimeError('Connect before scraping payments.')
    account_key = portal.state.get('accountKey')
    if not isinstance(account_key, str) or not re.fullmatch(r'[a-z][a-z0-9_]{1,63}', account_key):
        raise RuntimeError('A configured source account is required before scraping.')
    payment = None
    def page(offset):
        nonlocal payment
        result = portal.graphql(PAYMENT, {'id': payment_id, 'offset': offset})['me']['catererAccount']['billing']['vendorPayment']
        if not result or str(result['id']) != payment_id: raise RuntimeError('Payment was not accessible.')
        header = {k: v for k, v in result.items() if k != 'vendorPaymentItems'}
        if payment is not None and payment != header: raise RuntimeError('Payment changed during extraction. Retry.')
        payment = header
        return result['vendorPaymentItems']
    entries = collect(page)
    run_id = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ-') + uuid.uuid4().hex[:8]
    folder = Path(output) / payment_id / run_id
    folder.mkdir(parents=True, mode=0o700)
    os.chmod(folder.parent, 0o700)
    manifest = {'schemaVersion': 2, 'accountKey': account_key,
                'portalAccountId': portal.state.get('portalAccountId'), 'paymentId': payment_id, 'runId': run_id,
                'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                'source': 'ezCater partner portal', 'expectedOrderCount': len(entries), 'savedOrderCount': 0}
    try:
        write_private(folder / 'payment.json', payment)
        raw, _ = portal.download_report(payment_id)
        write_private(folder / 'payment.xlsx', raw)
        sheets = workbook_rows(raw)
        write_private(folder / 'workbook.json', sheets)
        reconciliation = reconcile(payment, entries, sheets)
        with open(folder / 'orders.ndjson', 'x') as stream:
            os.chmod(folder / 'orders.ndjson', 0o600)
            for entry in entries:
                reference = entry['order']
                order = portal.graphql(ORDER, {'id': identifier(reference['id'])})['me']['catererAccount']['order']
                if not order or any(str(order[k]) != str(reference[k]) for k in ('id', 'uuid', 'orderNumber')):
                    raise RuntimeError('Payment and order identifiers do not match.')
                if str(order['caterer']['id']) != str(payment['recipientId']):
                    raise RuntimeError('Order store and payment recipient do not match.')
                check_modifiers(order)
                if money(entry['paymentFinancials']['Food Total']) > 0 and not has_food_items(order):
                    reconciliation['warnings'].append('Paid food has no returned line items for payment item ' + entry['id'])
                    reconciliation['status'] = 'needs_review'
                record = {'schemaVersion': 2, 'accountKey': account_key, 'paymentId': payment_id, 'paymentItemId': entry['id'],
                          'amountPaid': entry['amountPaid'], 'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                          'financials': entry['paymentFinancials'], 'order': order}
                stream.write(json.dumps(record) + '\n'); stream.flush()
                manifest['savedOrderCount'] += 1
        write_private(folder / 'reconciliation.json', reconciliation)
        manifest.update(status='complete', reconciliationStatus=reconciliation['status'],
                        finishedAt=dt.datetime.now(dt.timezone.utc).isoformat())
        write_private(folder / 'manifest.json', manifest)
        portal.state['checkedAt'] = dt.datetime.now(dt.timezone.utc).timestamp()
        return {'status': 'connected', 'paymentId': payment_id, 'orderCount': len(entries),
                'runId': run_id, 'reconciliation': reconciliation,
                'message': 'Payment workbook and every linked order saved locally.'}
    except Exception as error:
        manifest['status'] = 'incomplete'
        write_private(folder / 'manifest.json', manifest)
        # Only the generated identifier crosses the private worker pipe. The
        # orchestrator reconstructs its own path and can preserve partial evidence.
        error.snapshot_run_id = run_id
        raise
