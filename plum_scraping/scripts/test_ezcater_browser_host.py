import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from ezcater_browser_host import BrowserHost, handle_browser_request, account_id


class Handler:
    def __init__(self, body, token=''):
        raw = json.dumps(body).encode()
        self.headers = {'Authorization': token, 'Content-Length': str(len(raw))}
        self.rfile = io.BytesIO(raw)

    def _write_json(self, status, body):
        self.status, self.body = status, body


class BrowserHostTests(unittest.TestCase):
    def test_shared_account_registry_and_environment_overrides(self):
        registry = Path(__file__).resolve().parents[2] / 'gcp-backend/src/services/ezcaterPortal/accounts.json'
        for definition in json.loads(registry.read_text()):
            key = 'EZCATER_PORTAL_' + definition['credentialPrefix'].upper() + '_ACCOUNT_ID'
            with patch.dict(os.environ, {key: ''}):
                self.assertEqual(account_id(definition['key']), definition['expectedPortalAccountId'])
            with patch.dict(os.environ, {key: ' 123456 '}):
                self.assertEqual(account_id(definition['key']), '123456')
            for bad in ['../../secret', '9' * 21, '１２３']:
                with patch.dict(os.environ, {key: bad}):
                    with self.assertRaises(ValueError):
                        account_id(definition['key'])

    def test_disabled_and_unauthorized_requests_do_not_launch_browser(self):
        with patch.dict(os.environ, {'EZCATER_BROWSER_HOST_ENABLED': 'false'}):
            handler = Handler({})
            handle_browser_request(handler)
            self.assertEqual(handler.status, 503)
        with patch.dict(os.environ, {'EZCATER_BROWSER_HOST_ENABLED': 'true', 'EZCATER_BROWSER_HOST_TOKEN': 'x' * 32}):
            handler = Handler({}, 'Bearer wrong')
            handle_browser_request(handler)
            self.assertEqual(handler.status, 403)
            handler = Handler({}, 'Bearer ' + 'x' * 32)
            with patch('ezcater_browser_host.browser_host.step', return_value={'status': 'connecting'}) as step:
                handle_browser_request(handler)
                self.assertEqual(handler.status, 200)
                step.assert_called_once()

    def test_rejects_unknown_account_identity_and_path_injection(self):
        host = BrowserHost()
        for account, identity in [('../toast', '943610'), ('rusty_taco', '945312')]:
            with self.assertRaises(ValueError):
                host.step({'accountKey': account, 'id': str(uuid4()), 'input': {
                    'action': 'start', 'expectedPortalAccountId': identity}})

    def test_brand_profiles_verification_and_cleanup(self):
        real_popen = subprocess.Popen
        configs = []
        def launch(args, **kwargs):
            self.assertTrue(str(args[-1]).endswith('ezcaterPortal/browser_login.py'))
            # A harmless subprocess stands in for Chrome, exercising real pipes.
            code = "import sys,json; c=json.loads(input()); print(json.dumps({'status':'verification_required','profile':c['profile']}),flush=True); v=json.loads(input()); print(json.dumps({'status':'connected','state':{'accountKey':c['accountKey']}}),flush=True)"
            child = real_popen([sys.executable, '-u', '-c', code], **kwargs)
            configs.append(child)
            return child
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {'EZCATER_BROWSER_PROFILE_DIR': root}), patch('ezcater_browser_host.subprocess.Popen', side_effect=launch):
            host = BrowserHost()
            try:
                for account, identity in [('rusty_taco', '943610'), ('dunn_brothers', '945312'), ('mooyah', '945902')]:
                    session_id = str(uuid4())
                    result = host.step({'accountKey': account, 'id': session_id, 'input': {
                        'action': 'start', 'email': 'test@example.com', 'password': 'test',
                        'expectedPortalAccountId': identity, 'profile': '/untrusted/path'}})
                    self.assertEqual(result['profile'], str(Path(root) / account))
                    with self.assertRaises(ValueError):
                        host.step({'accountKey': account, 'id': str(uuid4()), 'input': {'action': 'status'}})
                    result = host.step({'accountKey': account, 'id': session_id, 'input': {'action': 'verify', 'code': '123456'}})
                    self.assertEqual(result['state']['accountKey'], account)
                    self.assertNotIn(account, host.sessions)
                self.assertTrue(all(child.poll() is not None for child in configs))
            finally:
                host.close_all()


if __name__ == '__main__':
    unittest.main()
