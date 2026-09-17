import sys
from pathlib import Path as ModulePath
sys.path.insert(0, str(ModulePath(__file__).resolve().parents[1] / "scraping"))

import unittest
from unittest.mock import Mock, patch
from browser_login import BrowserLogin, CODE


class BrowserLoginTests(unittest.TestCase):
    def login(self):
        driver = Mock()
        driver.current_url = 'https://account.ezcater.com/u/login/password'
        login = BrowserLogin(driver, {'accountKey': 'dunn_brothers',
            'expectedPortalAccountId': '945312', 'email': 'test@example.com', 'password': 'synthetic'})
        login.visible = Mock(return_value=None)
        login.browser_attention = Mock(return_value=None)
        login.submit = Mock()
        return login

    def test_password_is_submitted_once_not_on_every_poll(self):
        login = self.login()
        field = Mock()
        login.visible.side_effect = lambda selector: field if selector == 'input[name="password"]' else None
        self.assertEqual(login.step({'action': 'status'})['status'], 'connecting')
        field.send_keys.assert_called_once_with('synthetic')
        self.assertEqual(login.step({'action': 'status'})['status'], 'browser_attention_required')
        login.submit.assert_called_once_with(field)

    def test_code_only_typed_when_submitted_through_site(self):
        login = self.login()
        field, remember = Mock(), Mock()
        remember.is_selected.return_value = False
        login.visible.side_effect = lambda selector: field if selector == CODE else remember if 'checkbox' in selector else None
        self.assertEqual(login.step({'action': 'status'})['status'], 'verification_required')
        field.send_keys.assert_not_called()
        self.assertEqual(login.step({'action': 'verify', 'code': '123456', 'remember': True})['status'], 'verifying')
        field.send_keys.assert_called_once_with('123456')
        remember.click.assert_called_once()
        login.submit.assert_called_once_with(field)

    def test_captcha_waits_without_clicking_or_typing(self):
        login = self.login()
        login.browser_attention.return_value = Mock()
        self.assertEqual(login.step({'action': 'verify', 'code': '123456'})['status'], 'browser_attention_required')
        login.visible.assert_not_called()
        login.submit.assert_not_called()

    def test_unknown_host_never_receives_credentials(self):
        login = self.login()
        login.driver.current_url = 'https://untrusted.example/login'
        self.assertEqual(login.step({'action': 'status'})['status'], 'browser_attention_required')
        login.visible.assert_not_called()
        login.submit.assert_not_called()

    def test_manual_completion_can_resume_the_same_browser(self):
        login = self.login()
        login.driver.current_url = 'https://partnerportal.ezcater.com/'
        login.connected = Mock(return_value={'status': 'connected', 'state': {'portalAccountId': '945312'}})
        self.assertEqual(login.step({'action': 'status'})['status'], 'connected')
        login.connected.assert_called_once()

    def test_expired_or_overused_code_does_not_submit(self):
        login = self.login()
        login.visible.return_value = Mock()
        login.attempts = 5
        self.assertEqual(login.step({'action': 'verify', 'code': '123456'})['status'], 'reconnect_required')
        login.submit.assert_not_called()
        login.attempts = 0
        login.challenge_started = 1
        with patch('browser_login.time.monotonic', return_value=602):
            self.assertEqual(login.step({'action': 'verify', 'code': '123456'})['status'], 'reconnect_required')
        login.submit.assert_not_called()

    def test_browser_cookie_export_is_verified_against_expected_brand(self):
        login = self.login()
        login.driver.execute_cdp_cmd.return_value = {'cookies': [
            {'name': 'session', 'value': 'synthetic', 'domain': '.ezcater.com'},
            {'name': 'other', 'value': 'unrelated', 'domain': '.example.com'},
        ]}
        login.driver.execute_script.return_value = 'test-agent'
        with patch('browser_login.Portal') as portal:
            portal.return_value.state = {}
            login.connected()
            self.assertEqual(portal.return_value.expected_account_id, '945312')
            portal.return_value.verify_identity.assert_called_once()
            self.assertEqual(len(portal.call_args.args[0]['cookies']), 1)


if __name__ == '__main__':
    unittest.main()
