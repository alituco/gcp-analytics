"""Long-lived SeleniumBase login, controlled only through private worker pipes.

No CAPTCHA solving. Operator can access the same browser display when needed.
Cookies leave this process only to the owning worker for encrypted persistence.
"""
import contextlib
import http.cookiejar
import json
import os
import signal
import sys
import time
from urllib.parse import urlsplit
from portal_http_worker import Portal

AUTH_HOSTS = {'www.ezcater.com', 'account.ezcater.com'}
CODE = 'input[name="code"],input[name="otp"],input[name="verification_code"],input[name="verificationCode"]'

class BrowserLogin:
    def __init__(self, driver, config):
        self.driver = driver
        self.config = config
        self.submitted = set()
        self.challenge_started = None
        self.attempts = 0
        self.deadline = time.monotonic() + 900

    def visible(self, selector):
        return next((e for e in self.driver.find_elements('css selector', selector)
                     if e.is_displayed() and e.is_enabled()), None)

    def submit(self, element):
        # Submit the form that owns the credential/code field.
        button = self.driver.execute_script(
            "return arguments[0].form && arguments[0].form.querySelector('button[type=submit],input[type=submit],button:not([type])')", element)
        if not button:
            raise RuntimeError('Login form changed. Open the browser to continue.')
        button.click()

    def browser_attention(self):
        # Only visible challenges trigger manual handoff; hidden integration
        # fields alone are not evidence of a CAPTCHA being presented.
        return self.visible('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],[class*="captcha"] input:not([type=hidden])')

    def connected(self):
        cookies = []
        for c in self.driver.execute_cdp_cmd('Network.getAllCookies', {})['cookies']:
            domain = c['domain']
            if domain.lstrip('.') != 'ezcater.com' and not domain.lstrip('.').endswith('.ezcater.com'):
                continue
            expires = c.get('expires', -1)
            cookie = http.cookiejar.Cookie(0, c['name'], c['value'], None, False,
                domain, True, domain.startswith('.'), c.get('path', '/'), True,
                c.get('secure', True), int(expires) if expires > 0 else None,
                expires <= 0, None, None, {'HttpOnly': c.get('httpOnly', False)})
            fields = dict(cookie.__dict__)
            fields['rest'] = fields.pop('_rest')
            cookies.append(fields)
        portal = Portal({'accountKey': self.config['accountKey'], 'status': 'connected',
            'cookies': cookies, 'userAgent': self.driver.execute_script('return navigator.userAgent')})
        portal.expected_account_id = self.config['expectedPortalAccountId']
        portal.verify_identity()
        portal.state['checkedAt'] = time.time()
        return {'status': 'connected', 'state': portal.export()}

    def step(self, command):
        if time.monotonic() > self.deadline:
            return {'status': 'reconnect_required', 'error': 'Login expired. Connect again.'}
        host = urlsplit(self.driver.current_url).hostname
        if host == 'partnerportal.ezcater.com':
            return self.connected()
        if host not in AUTH_HOSTS:
            return {'status': 'browser_attention_required'}
        if self.browser_attention():
            return {'status': 'browser_attention_required'}
        field = self.visible(CODE)
        if field:
            if self.challenge_started is None:
                self.challenge_started = time.monotonic()
            if time.monotonic() - self.challenge_started > 600 or self.attempts >= 5:
                return {'status': 'reconnect_required', 'error': 'Verification expired. Connect again.'}
            if command.get('action') == 'verify':
                code = str(command.get('code', ''))
                if not code.isdigit() or not 4 <= len(code) <= 10:
                    return {'status': 'verification_required', 'error': 'Enter the numeric code from your email.'}
                self.attempts += 1
                field.clear()
                field.send_keys(code)
                remember = self.visible('input[type=checkbox][name*="remember" i]')
                if remember and remember.is_selected() != bool(command.get('remember', True)):
                    remember.click()
                self.submit(field)
                return {'status': 'verifying'}
            return {'status': 'verification_required'}
        for name, selector in [
            ('password', 'input[name="password"]'),
            ('email', 'input[name="contact[username]"],input[name="username"],input[type=email]'),
        ]:
            field = self.visible(selector)
            if field:
                marker = (self.driver.current_url, name)
                if marker in self.submitted:
                    return {'status': 'browser_attention_required'}
                # Username/password can appear in the same form.
                if name == 'password':
                    email = self.visible('input[name="username"],input[type=email]')
                    if email:
                        email.clear()
                        email.send_keys(self.config['email'])
                field.clear()
                field.send_keys(self.config[name])
                self.submitted.add(marker)
                self.submit(field)
                return {'status': 'connecting'}
        return {'status': 'browser_attention_required'}

def main():
    local_enabled = os.environ.get('APP_ENV') == 'staging' and os.environ.get('EZCATER_PORTAL_ENABLED') == 'true'
    host_enabled = os.environ.get('EZCATER_BROWSER_HOST_ENABLED') == 'true'
    if not (local_enabled or host_enabled):
        return
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    os.umask(0o077)
    stream = sys.stdin
    config = json.loads(stream.readline())
    output = sys.stdout
    def reply(value):
        output.write(json.dumps(value) + '\n')
        output.flush()
    try:
        # Suppress framework output: stdout is a private JSON protocol.
        with contextlib.redirect_stdout(sys.stderr):
            from seleniumbase import SB
            os.makedirs(config['profile'], mode=0o700, exist_ok=True)
            # An existing DISPLAY allows the operator to attach to this same
            # desktop. Otherwise SeleniumBase supplies a virtual display on Linux.
            with SB(browser='chrome', headed=True, user_data_dir=config['profile'],
                    xvfb=sys.platform.startswith('linux') and not bool(os.environ.get('DISPLAY'))) as sb:
                sb.driver.set_page_load_timeout(40)
                sb.driver.get('https://www.ezcater.com/caterer_portal/sign_in')
                login = BrowserLogin(sb.driver, config)
                reply(login.step({'action': 'status'}))
                for line in stream:
                    command = json.loads(line)
                    result = login.step(command)
                    reply(result)
                    if result['status'] in ('connected', 'reconnect_required'):
                        break
    except Exception:
        reply({'status': 'reconnect_required', 'error': 'Browser login stopped. Check the browser or connect again.'})

if __name__ == '__main__':
    main()
