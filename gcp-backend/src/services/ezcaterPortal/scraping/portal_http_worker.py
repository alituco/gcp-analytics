"""HTTP-only portal adapter. JSON stdin/stdout are private pipes to the backend.

No cookies, credentials, verification tokens or signed links go to logs/browser.
"""
import http.cookiejar
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser

API = 'https://ezmanage-api.ezcater.com/graphql'
HOSTS = {'www.ezcater.com', 'account.ezcater.com', 'partnerportal.ezcater.com', 'ezmanage-api.ezcater.com'}

class PortalFailure(RuntimeError):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind

def allowed(url):
    u = urllib.parse.urlsplit(url)
    return u.scheme == 'https' and u.hostname in HOSTS and u.port in (None, 443) and not u.username

class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed(newurl): raise RuntimeError('Unexpected redirect; stopped.')
        return super().redirect_request(req, fp, code, msg, headers, newurl)

class Forms(HTMLParser):
    def __init__(self):
        super().__init__(); self.forms = []; self.current = None
    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == 'form':
            self.current = {'action': d.get('action', ''), 'fields': {}, 'inputs': []}
            self.forms.append(self.current)
        if tag in ('input', 'button') and self.current is not None and d.get('name'):
            self.current['inputs'].append({'name': d['name'], 'type': d.get('type', 'text'), 'value': d.get('value', '')})
            if tag == 'input' and d.get('type') not in ('checkbox', 'radio'):
                self.current['fields'][d['name']] = d.get('value', '')
    def handle_endtag(self, tag):
        if tag == 'form': self.current = None

def parse_form(html, url, field):
    p = Forms(); p.feed(html)
    for f in p.forms:
        if field in f['fields']:
            f['action'] = urllib.parse.urljoin(url, f['action'])
            if not allowed(f['action']): raise RuntimeError('Unexpected form destination.')
            return f
    return None

class Portal:
    def __init__(self, state):
        self.state = state; self.jar = http.cookiejar.CookieJar()
        for c in state.get('cookies', []): self.jar.set_cookie(http.cookiejar.Cookie(**c))
        self.opener = urllib.request.build_opener(Redirect(), urllib.request.HTTPCookieProcessor(self.jar))
        self.expected_account_id = None
    def verify_identity(self):
        data = self.graphql('query PortalConnectionIdentity { me { catererAccount { id } } }')
        account_id = str(((data.get('me') or {}).get('catererAccount') or {}).get('id') or '')
        if not re.fullmatch(r'\d{1,20}', account_id):
            raise PortalFailure('auth_required', 'Account verification failed. Reconnect this account.')
        expected = self.expected_account_id or self.state.get('portalAccountId')
        if expected and account_id != str(expected):
            raise PortalFailure('account_mismatch', 'The portal returned a different account. Check the selected account credentials before continuing.')
        self.state['portalAccountId'] = account_id
        return account_id
    def export(self):
        self.state['cookies'] = [dict(version=c.version, name=c.name, value=c.value, port=c.port,
            port_specified=c.port_specified, domain=c.domain, domain_specified=c.domain_specified,
            domain_initial_dot=c.domain_initial_dot, path=c.path, path_specified=c.path_specified,
            secure=c.secure, expires=c.expires, discard=c.discard, comment=c.comment,
            comment_url=c.comment_url, rest=c._rest, rfc2109=c.rfc2109) for c in self.jar]
        return self.state
    def request(self, url, data=None, form=False):
        if not allowed(url): raise RuntimeError('Unexpected request destination.')
        h = {'User-Agent': self.state.get('userAgent') or 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0'}
        body = None
        if data is not None:
            body = (urllib.parse.urlencode(data) if form else json.dumps(data)).encode()
            h['Content-Type'] = 'application/x-www-form-urlencoded' if form else 'application/json'
            h['Origin'] = 'https://' + urllib.parse.urlsplit(url).netloc if form else 'https://partnerportal.ezcater.com'
        if url == API:
            h.update({'apollographql-client-name': 'ezcater-ezmanage-ui', 'apollographql-client-version': '8d5cd814a5', 'x-ezcater-service-name': 'ezcater-ezmanage-ui', 'x-ezcater-source': 'client'})
        try:
            with self.opener.open(urllib.request.Request(url, data=body, headers=h), timeout=25) as r:
                if url == API and urllib.parse.urlsplit(r.geturl()).hostname != 'ezmanage-api.ezcater.com':
                    raise PortalFailure('auth_required', 'Reconnect ezCater to continue this run.')
                return r.geturl(), r.read().decode('utf-8')
        except urllib.error.HTTPError as e:
            if e.code in (401,403):
                raise PortalFailure('auth_required', 'ezCater requires login or browser verification. Reconnect to continue.') from None
            if e.code == 429 or e.code >= 500:
                raise PortalFailure('transient', 'ezCater is temporarily unavailable or rate limited.') from None
            raise PortalFailure('request_failed', 'Portal returned HTTP %d. Check the connection or use browser-assisted login.' % e.code) from None
        except (urllib.error.URLError, TimeoutError):
            raise PortalFailure('transient', 'Portal network request timed out or could not connect.') from None
    def graphql(self, query, variables=None):
        name = re.search(r'(?:query|mutation)\s+(\w+)', query).group(1)
        _, raw = self.request(API, [{'operationName': name, 'query': query, 'variables': variables or {}}])
        result = json.loads(raw)[0]
        if result.get('errors'):
            auth_error = any(str(e.get('extensions', {}).get('code', '')).upper() in ('UNAUTHENTICATED', 'FORBIDDEN')
                             or re.search(r'not authenticated|must be logged|authentication required', str(e.get('message','')), re.I)
                             for e in result['errors'])
            if auth_error: raise PortalFailure('auth_required', 'Reconnect ezCater to continue this run.')
            raise PortalFailure('query_rejected', 'Portal rejected the data query. It needs review; repeated logins may not help.')
        if not (result.get('data') or {}).get('me'):
            # Report generation mutations do not contain a me field.
            if query.lstrip().startswith('query'):
                raise PortalFailure('auth_required', 'Reconnect ezCater to continue this run.')
        return result['data']
    def finish(self, url, html):
        if urllib.parse.urlsplit(url).hostname == 'partnerportal.ezcater.com':
            self.verify_identity()
            self.state.update(status='connected', checkedAt=time.time())
            self.state.pop('challenge', None)
            return {'status': 'connected', 'message': 'Connected to ezCater.'}
        # Only support an actual returned code form. Unknown challenges stop safely.
        for field in ('code', 'otp', 'verification_code', 'verificationCode'):
            f = parse_form(html, url, field)
            if f:
                self.state.update(status='verification_required', challenge={'form': f, 'field': field, 'created': time.time(), 'attempts': 0})
                return {'status': 'verification_required', 'message': 'Enter the verification code ezCater emailed you.'}
        p = Forms(); p.feed(html)
        # Names/types only, never values or response HTML; useful for an unsupported challenge.
        shape = [{'fields': [{'name': x['name'], 'type': x['type']} for x in f['inputs']]} for f in p.forms]
        self.state['status'] = 'reconnect_required'
        return {'status': 'reconnect_required', 'message': 'Unrecognized authentication step. No bypass attempted.', 'diagnostic': shape}
    def start(self, email, password):
        self.state.pop('challenge', None)
        url, html = self.request('https://www.ezcater.com/caterer_portal/sign_in')
        f = parse_form(html, url, 'contact[username]')
        if f:
            f['fields']['contact[username]'] = email
            url, html = self.request(f['action'], f['fields'], True)
        f = parse_form(html, url, 'password')
        if f:
            if any(re.search(r'captcha', name, re.I) for name in f['fields']):
                raise PortalFailure('browser_required', 'Browser login is required.')
            f['fields'].update(username=email, password=password)
            url, html = self.request(f['action'], f['fields'], True)
        return self.finish(url, html)
    def verify(self, code, remember):
        ch = self.state.get('challenge')
        if not ch or time.time() - ch['created'] > 600: raise RuntimeError('Verification expired. Start again.')
        if ch['attempts'] >= 5: raise RuntimeError('Too many code attempts. Start again.')
        ch['attempts'] += 1
        fields = ch['form']['fields'].copy(); fields[ch['field']] = code
        for x in ch['form']['inputs']:
            if x['type'] == 'submit' and x['name'] == 'action' and x['value'] == 'default':
                fields['action'] = 'default'
        # Submit only a remember-device checkbox actually present in the source form.
        for x in ch['form']['inputs']:
            if x['type'] == 'checkbox' and re.search(r'remember', x['name'], re.I):
                fields.pop(x['name'], None)
                if remember: fields[x['name']] = x['value'] or 'on'
        url, html = self.request(ch['form']['action'], fields, True)
        result = self.finish(url, html)
        if result['status'] == 'verification_required':
            self.state['challenge']['attempts'] = ch['attempts']
            self.state['challenge']['created'] = ch['created']
            result['message'] = 'Code not accepted. Check the code and try again.'
        return result
    def test(self, date):
        if self.state.get('status') != 'connected': raise RuntimeError('Connect before testing a report.')
        q = '''query PaymentsPaymentsTablePaymentsQuery($date: [Date!]) { me { catererAccount { billing {
          vendorPayments(offset: 0, limit: 1, orderBy: {field: SENT_ON, direction: DESC}, expectedExecutionDate: $date) {
            totalCount edges { node { id amount } }
          } } } } }'''
        result = self.graphql(q, {'date': [date]})['me']['catererAccount']['billing']['vendorPayments']
        if not result['edges']: return {'status': 'connected', 'message': 'No payments on this sent date.', 'paymentCount': result['totalCount']}
        payment = result['edges'][0]['node']
        raw, sheets = self.download_report(payment['id'])
        self.state['checkedAt'] = time.time()
        return {'status': 'connected', 'message': 'Payment list and Excel download succeeded.', 'paymentCount': result['totalCount'], 'paymentId': payment['id'], 'bytes': len(raw), 'sheets': sheets}
    def download_report(self, payment_id):
        variables = {'vendorPaymentId': payment_id}
        success = self.graphql('mutation GenerateVendorPaymentOrdersReportRedesign($vendorPaymentId: ID!) { generateVendorPaymentOrdersReport(vendorPaymentId: $vendorPaymentId) { success } }', variables)
        if not success['generateVendorPaymentOrdersReport']['success']: raise RuntimeError('Report generation failed.')
        url = None
        for _ in range(8):
            data = self.graphql('query VendorPaymentOrdersReportQueryRedesign($vendorPaymentId: ID!) { me { catererAccount { billing { vendorPayment(id: $vendorPaymentId) { reportDownloadUrl } } } } }', variables)
            url = data['me']['catererAccount']['billing']['vendorPayment']['reportDownloadUrl']
            if url: break
            time.sleep(3)
        if not url: raise RuntimeError('Report not ready yet. Try later.')
        u = urllib.parse.urlsplit(url)
        if u.scheme != 'https' or u.hostname != 'ezcater-ezrails-production.s3.amazonaws.com': raise RuntimeError('Unexpected report host.')
        # No cookies on S3 requests and no redirects to other hosts.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args): raise RuntimeError('Unexpected download redirect.')
        with urllib.request.build_opener(NoRedirect()).open(url, timeout=30) as r: raw = r.read(20 * 1024 * 1024 + 1)
        if len(raw) > 20 * 1024 * 1024: raise RuntimeError('Report too large for local test.')
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            if sum(x.file_size for x in z.infolist()) > 100 * 1024 * 1024: raise RuntimeError('Workbook expands beyond test limit.')
            if z.testzip(): raise RuntimeError('Corrupt workbook.')
            root = ET.fromstring(z.read('xl/workbook.xml'))
            sheets = [s.attrib['name'] for s in root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet')]
        return raw, sheets

def run(payload):
    client = Portal(payload.get('state', {}))
    try:
        account_key = payload.get('accountKey')
        if not isinstance(account_key, str) or not re.fullmatch(r'[a-z][a-z0-9_]{1,63}', account_key):
            raise PortalFailure('account_mismatch', 'A configured account is required.')
        if client.state.get('accountKey') not in (None, account_key):
            raise PortalFailure('account_mismatch', 'Saved session belongs to a different account.')
        client.state['accountKey'] = account_key
        client.expected_account_id = payload.get('expectedPortalAccountId') or client.state.get('portalAccountId')
        action = payload['action']
        if action in ('test', 'payments', 'scrape', 'inspect', 'inventory', 'identity'):
            if client.state.get('status') != 'connected': raise RuntimeError('Connect before reading this account.')
            client.verify_identity()
        if action == 'start': result = client.start(payload['email'], payload['password'])
        elif action == 'verify': result = client.verify(payload['code'], payload.get('remember', True))
        elif action == 'test': result = client.test(payload['date'])
        elif action == 'identity':
            client.state['checkedAt'] = time.time()
            result = {'status': 'connected', 'portalAccountId': client.state['portalAccountId']}
        elif action == 'inspect':
            from payment_scraper import PAYMENTS
            page = client.graphql(PAYMENTS, {'date': None, 'offset': 0})['me']['catererAccount']['billing']['vendorPayments']
            result = {'status': 'connected', 'portalAccountId': client.state['portalAccountId'],
                      'totalPayments': page['totalCount'], 'payments': [edge['node'] for edge in page['edges'][:10]]}
        elif action == 'inventory':
            from payment_scraper import PAYMENTS, collect
            payments = collect(lambda offset: client.graphql(PAYMENTS, {'date': None, 'offset': offset})['me']['catererAccount']['billing']['vendorPayments'])
            recipients = {}
            for payment in payments:
                key = str(payment['recipientId'])
                if key not in recipients: recipients[key] = {'recipientId': key, 'latestPayment': payment, 'paymentCount': 0}
                recipients[key]['paymentCount'] += 1
            result = {'status': 'connected', 'portalAccountId': client.state['portalAccountId'],
                      'totalPayments': len(payments), 'recipients': list(recipients.values())}
        elif action == 'payments':
            from payment_scraper import list_payments
            if client.state.get('status') != 'connected': raise RuntimeError('Connect before listing payments.')
            payments = list_payments(client, payload['date'])
            result = {'status': 'connected', 'payments': payments, 'paymentCount': len(payments)}
        elif action == 'scrape':
            from payment_scraper import scrape_payment
            result = scrape_payment(client, payload['paymentId'], payload['output'])
        else: raise RuntimeError('Unknown action.')
    except Exception as e:
        kind = getattr(e, 'kind', 'extraction_failed')
        if kind in ('auth_required', 'account_mismatch'): client.state['status'] = 'reconnect_required'
        result = {'status': client.state.get('status', 'reconnect_required'), 'errorKind': kind,
                  'error': str(e) if isinstance(e, RuntimeError) else 'Portal request failed; inspect the run before retrying.'}
        snapshot_id = getattr(e, 'snapshot_run_id', None)
        if (payload.get('action') == 'scrape' and isinstance(snapshot_id, str)
                and re.fullmatch(r'\d{8}T\d{6}Z-[a-f0-9]{8}', snapshot_id)):
            result['runId'] = snapshot_id
            result['error'] = 'Payment extraction stopped; partial source files were retained.'
    return {'state': client.export(), 'result': result}

if __name__ == '__main__':
    print(json.dumps(run(json.load(sys.stdin))))
