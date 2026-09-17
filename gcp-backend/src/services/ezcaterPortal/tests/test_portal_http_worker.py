import sys
from pathlib import Path as ModulePath
sys.path.insert(0, str(ModulePath(__file__).resolve().parents[1] / "scraping"))

import time
import unittest
from unittest.mock import patch
from portal_http_worker import Forms, Portal, PortalFailure, allowed, parse_form, run
import urllib.error
import json

FORM = '''<form method="post"><input type="hidden" name="state" value="secret-state">
<input name="code"><input type="checkbox" name="rememberBrowser" value="true">
<button type="submit" name="action" value="default">Continue</button></form>'''

class WorkerTest(unittest.TestCase):
    def test_http_captcha_form_requests_browser_fallback_without_submitting_password(self):
        p = Portal({})
        html = '<form><input name="password"><input type="hidden" name="captcha" value=""></form>'
        with patch.object(p, 'request', return_value=('https://account.ezcater.com/u/login/password', html)) as request:
            with self.assertRaises(PortalFailure) as error:
                p.start('test@example.com', 'synthetic-password')
            self.assertEqual(error.exception.kind, 'browser_required')
            request.assert_called_once_with('https://www.ezcater.com/caterer_portal/sign_in')

    def test_destination_guard(self):
        self.assertTrue(allowed('https://account.ezcater.com/u/mfa-email-challenge'))
        for url in ['http://account.ezcater.com', 'https://account.ezcater.com.evil.com', 'https://evil.com', 'https://a@account.ezcater.com', 'https://account.ezcater.com:444']:
            self.assertFalse(allowed(url))

    def test_challenge_and_remember(self):
        p = Portal({})
        url = 'https://account.ezcater.com/u/mfa-email-challenge?state=opaque'
        result = p.finish(url, FORM)
        self.assertEqual(result['status'], 'verification_required')
        self.assertNotIn('secret-state', str(result))
        with patch.object(p, 'request', return_value=(url, FORM)) as request:
            p.verify('123456', True)
            fields = request.call_args.args[1]
            self.assertEqual(fields['rememberBrowser'], 'true')
            self.assertEqual(fields['action'], 'default')
            self.assertEqual(fields['code'], '123456')
            self.assertEqual(p.state['challenge']['attempts'], 1)
        with patch.object(p, 'request', return_value=(url, FORM)) as request:
            p.verify('123456', False)
            self.assertNotIn('rememberBrowser', request.call_args.args[1])

    def test_attempt_limit_and_expiry(self):
        p = Portal({}); p.finish('https://account.ezcater.com/u/mfa-email-challenge', FORM)
        p.state['challenge']['attempts'] = 5
        with self.assertRaisesRegex(RuntimeError, 'Too many'): p.verify('123456', True)
        p.state['challenge']['attempts'] = 0
        p.state['challenge']['created'] = time.time() - 601
        with self.assertRaisesRegex(RuntimeError, 'expired'): p.verify('123456', True)

    def test_cookie_round_trip(self):
        import http.cookiejar
        p = Portal({})
        p.jar.set_cookie(http.cookiejar.Cookie(0, 'auth', 'private', None, False, '.ezcater.com', True, True, '/', True, True, None, True, None, None, {}))
        restored = Portal(p.export())
        self.assertEqual(next(iter(restored.jar)).value, 'private')

    def test_no_order_mutations_without_connection(self):
        with self.assertRaisesRegex(RuntimeError, 'Connect'): Portal({}).test('2026-09-08')

    def test_unknown_form_does_not_leak_values(self):
        r = Portal({}).finish('https://account.ezcater.com/u/unknown', '<form><input name="state" value="secret-token"></form>')
        self.assertNotIn('secret-token', str(r))
        self.assertEqual(r['status'], 'reconnect_required')

    def test_http_failure_classification(self):
        p = Portal({})
        for code, kind in [(401,'auth_required'), (403,'auth_required'), (429,'transient'), (503,'transient'), (400,'request_failed')]:
            with patch.object(p.opener, 'open', side_effect=urllib.error.HTTPError('https://ezmanage-api.ezcater.com/graphql', code, 'private remote body', {}, None)):
                with self.assertRaises(PortalFailure) as error:
                    p.request('https://ezmanage-api.ezcater.com/graphql')
                self.assertEqual(error.exception.kind, kind)
                self.assertNotIn('private', str(error.exception))

    def test_graphql_auth_and_query_failures_are_distinct(self):
        p = Portal({})
        for payload,kind in [({'errors':[{'extensions':{'code':'UNAUTHENTICATED'}}]},'auth_required'), ({'data':{'me':None}},'auth_required'), ({'data':None},'auth_required'), ({'errors':[{'message':'unknown field private-data'}]},'query_rejected')]:
            with patch.object(p,'request',return_value=('',json.dumps([payload]))):
                with self.assertRaises(PortalFailure) as error: p.graphql('query Check { me { id } }')
                self.assertEqual(error.exception.kind,kind)
                self.assertNotIn('private-data',str(error.exception))

    def test_partial_scrape_failure_returns_only_safe_snapshot_identifier(self):
        for kind in ('auth_required', 'transient', 'extraction_failed'):
            failure = RuntimeError('private URL and secret response')
            failure.kind = kind
            failure.snapshot_run_id = '20260915T190000Z-abcdef12'
            with patch('payment_scraper.scrape_payment', side_effect=failure), patch.object(Portal, 'verify_identity', return_value='123'):
                result = run({'accountKey': 'rusty_taco', 'action': 'scrape', 'state': {'status': 'connected'},
                              'paymentId': '123', 'output': '/private/artifact/path'})['result']
            self.assertEqual(result['runId'], failure.snapshot_run_id)
            self.assertEqual(result['errorKind'], kind)
            self.assertNotIn('private', json.dumps(result))
            self.assertNotIn('secret', json.dumps(result))
            self.assertEqual(result['status'], 'reconnect_required' if kind == 'auth_required' else 'connected')

    def test_partial_scrape_rejects_untrusted_snapshot_identifiers(self):
        for snapshot_id in ('../../credentials', '/tmp/secret', '20260915T190000Z-abc', None):
            failure = RuntimeError('Extraction failed')
            failure.snapshot_run_id = snapshot_id
            with patch('payment_scraper.scrape_payment', side_effect=failure), patch.object(Portal, 'verify_identity', return_value='123'):
                result = run({'accountKey': 'rusty_taco', 'action': 'scrape', 'state': {'status': 'connected'},
                              'paymentId': '123', 'output': '/private/artifact/path'})['result']
            self.assertNotIn('runId', result)

    def test_account_identity_is_pinned_and_rechecked(self):
        p = Portal({'accountKey': 'dunn_brothers'})
        with patch.object(p, 'graphql', return_value={'me': {'catererAccount': {'id': '456'}}}):
            self.assertEqual(p.verify_identity(), '456')
            self.assertEqual(p.state['portalAccountId'], '456')
        with patch.object(p, 'graphql', return_value={'me': {'catererAccount': {'id': '123'}}}):
            with self.assertRaisesRegex(PortalFailure, 'different account'): p.verify_identity()
        self.assertEqual(p.state['portalAccountId'], '456')

    def test_wrong_account_cannot_scrape_or_make_requests(self):
        with patch.object(Portal, 'request') as request, patch('payment_scraper.scrape_payment') as scrape:
            result = run({'accountKey': 'dunn_brothers', 'action': 'scrape',
                          'state': {'accountKey': 'rusty_taco', 'status': 'connected'}})['result']
            self.assertEqual(result['errorKind'], 'account_mismatch')
            request.assert_not_called(); scrape.assert_not_called()

    def test_missing_account_stops_before_any_portal_request(self):
        with patch.object(Portal, 'request') as request:
            result = run({'action': 'start', 'state': {}})['result']
            self.assertEqual(result['errorKind'], 'account_mismatch')
            request.assert_not_called()

if __name__ == '__main__': unittest.main()
