"""Private browser bridge for the existing host service. Never log payloads.

Only browser login runs here; extraction and encrypted session persistence stay
in the backend. Profiles and account identities are selected by the host.
"""
import hmac
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import threading
import time
from uuid import UUID

def account_id(account):
    registry = Path(__file__).resolve().parent / 'ezcaterPortal' / 'config' / 'accounts.json'
    if not registry.exists():
        registry = Path(__file__).resolve().parents[2] / 'gcp-backend/src/services/ezcaterPortal/config/accounts.json'
    records = json.loads(registry.read_text())
    definition = next((item for item in records if item['key'] == account), None)
    if not definition:
        raise ValueError('Unknown account')
    identity = os.environ.get('EZCATER_PORTAL_' + definition['credentialPrefix'].upper() + '_ACCOUNT_ID', '').strip() or definition['expectedPortalAccountId']
    if not identity.isascii() or not identity.isdigit() or not 1 <= len(identity) <= 20:
        raise ValueError('Invalid account identity')
    return identity
MAX_BODY = 16384


class BrowserHost:
    def __init__(self):
        self.sessions = {}
        self.lock = threading.Lock()

    def _close(self, account):
        session = self.sessions.pop(account, None)
        if session:
            child = session['child']
            try:
                os.killpg(child.pid, signal.SIGTERM)
                child.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                pass
            # Chrome descendants can survive the Python parent's exit.
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
            child.stdin.close()
            child.stdout.close()

    def close_all(self):
        with self.lock:
            for account in list(self.sessions):
                self._close(account)

    def step(self, body):
        account, session_id = body.get('accountKey'), body.get('id')
        command = body.get('input', {})
        expected_identity = account_id(account)
        if not isinstance(command, dict):
            raise ValueError('Invalid account or command')
        UUID(str(session_id))
        action = command.get('action')
        if action not in ('start', 'status', 'verify', 'close'):
            raise ValueError('Invalid action')
        # Separate lock from Plum's work queue: waiting for a human must not
        # reserve the Plum/Toast ingestion queue.
        with self.lock:
            session = self.sessions.get(account)
            if session and session['id'] != session_id:
                raise ValueError('Another login owns this account')
            if action == 'close':
                self._close(account)
                return {'status': 'disconnected'}
            if not session:
                if action != 'start':
                    raise ValueError('Browser session ended. Connect again.')
                if command.get('expectedPortalAccountId') != expected_identity:
                    raise ValueError('Account identity mismatch')
                if not all(isinstance(command.get(k), str) and command[k] for k in ('email', 'password')):
                    raise ValueError('Credentials required')
                root = Path(os.environ.get('EZCATER_BROWSER_PROFILE_DIR', '/home/opsgui/chrome-profiles/ezcater'))
                profile = root / account
                profile.mkdir(parents=True, exist_ok=True, mode=0o700)
                script = Path(__file__).resolve().parent / 'ezcaterPortal' / 'scraping' / 'browser_login.py'
                child = subprocess.Popen([sys.executable, '-u', str(script)],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    start_new_session=True)
                session = {'id': session_id, 'child': child}
                self.sessions[account] = session
                # A hard lifetime also cleans up abandoned sessions if the
                # backend dies while an operator is looking at a CAPTCHA.
                timer = threading.Timer(900, self.expire, args=(account, session_id))
                timer.daemon = True
                timer.start()
                payload = {k: command[k] for k in ('email', 'password', 'expectedPortalAccountId')}
                payload.update(accountKey=account, profile=str(profile))
            else:
                if action == 'start':
                    raise ValueError('Login already started')
                payload = {k: command[k] for k in ('action', 'code', 'remember') if k in command}
            try:
                child = session['child']
                child.stdin.write((json.dumps(payload) + '\n').encode())
                child.stdin.flush()
                deadline = time.monotonic() + 85
                output = bytearray()
                while b'\n' not in output:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or not select.select([child.stdout], [], [], remaining)[0]:
                        raise TimeoutError()
                    chunk = os.read(child.stdout.fileno(), 65536)
                    if not chunk or len(output) + len(chunk) > 2_000_000:
                        raise ValueError('Invalid browser response')
                    output.extend(chunk)
                result = json.loads(output)
                if result.get('status') in ('connected', 'reconnect_required'):
                    self._close(account)
                return result
            except Exception:
                self._close(account)
                raise ValueError('Browser login stopped. Connect again.') from None

    def expire(self, account, session_id):
        with self.lock:
            if self.sessions.get(account, {}).get('id') == session_id:
                self._close(account)


browser_host = BrowserHost()


def handle_browser_request(handler):
    token = os.environ.get('EZCATER_BROWSER_HOST_TOKEN', '')
    if os.environ.get('EZCATER_BROWSER_HOST_ENABLED') != 'true' or len(token) < 32:
        handler._write_json(503, {'error': 'Browser host is disabled or not configured'})
        return
    if not hmac.compare_digest(handler.headers.get('Authorization', ''), 'Bearer ' + token):
        handler._write_json(403, {'error': 'Forbidden'})
        return
    try:
        length = int(handler.headers.get('Content-Length', '0'))
        if not 0 < length <= MAX_BODY:
            raise ValueError()
        body = json.loads(handler.rfile.read(length))
        if not isinstance(body, dict):
            raise ValueError()
    except (ValueError, TypeError):
        handler._write_json(400, {'error': 'Invalid browser request'})
        return
    try:
        handler._write_json(200, browser_host.step(body))
    except Exception:
        handler._write_json(409, {'error': 'Browser login stopped or is busy. Connect again.'})
