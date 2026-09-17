"""Manual Chrome sign-in for one staging portal account, then HTTP identity check.

Optional local commissioning helper, not a scheduled worker dependency.
Requires websocket-client and Google Chrome. No CAPTCHA/MFA bypass, no scraping,
and no DB/S3 writes. Stop the API and worker first to avoid concurrent session writes.
"""
import argparse
import http.cookiejar
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlsplit

BACKEND = Path(__file__).resolve().parents[2]


def node(script, account, data=None):
    result = subprocess.run(['node', '--import', 'tsx', '-e', script, account],
                            cwd=BACKEND, input=data, text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError('Local session setup failed. No credentials or remote errors were logged.')
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--account', required=True)
    parser.add_argument('--port', type=int, default=9237)
    args = parser.parse_args()
    if os.environ.get('APP_ENV') != 'staging' or os.environ.get('EZCATER_PORTAL_ENABLED') != 'true':
        raise RuntimeError('This helper is available only in explicitly enabled staging.')
    if not 1024 <= args.port <= 65535:
        raise RuntimeError('Choose an unprivileged local browser port.')
    import websocket
    config = node('''const fs=require('node:fs'),path=require('node:path');
const {parse}=require('dotenv');const {getPortalAccount,accountStorage}=require('./src/services/ezcaterPortal/config/accounts');
const {accountCredentials}=require('./src/services/ezcaterPortal/auth/portalConnection.service');
const key=process.argv[1],account=getPortalAccount(key);
const creds=accountCredentials(key,parse(fs.readFileSync(path.resolve(process.env.EZCATER_PORTAL_CREDENTIALS_FILE||'../scratch/ezcater_cred.env'))));
console.log(JSON.stringify({key,label:account.label,root:accountStorage(key),...creds}));''', args.account)
    os.umask(0o077)
    profile = Path(config['root']) / 'browser-profile'
    profile.mkdir(parents=True, exist_ok=True, mode=0o700)
    endpoint = 'http://127.0.0.1:%d' % args.port
    try:
        with urllib.request.urlopen(endpoint + '/json/version', timeout=1):
            raise RuntimeError('Browser port is already in use. Choose another port.')
    except urllib.error.URLError:
        pass
    chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    if not Path(chrome).is_file():
        raise RuntimeError('This local helper requires Google Chrome on macOS.')
    process = subprocess.Popen([chrome, '--user-data-dir=' + str(profile),
                                '--remote-debugging-port=' + str(args.port),
                                '--remote-debugging-address=127.0.0.1', '--no-first-run',
                                'https://www.ezcater.com/caterer_portal/sign_in'],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(config['label'] + ': separate Chrome window opened. Complete sign-in and email verification there.', flush=True)
    ws = None
    try:
        for _ in range(60):
            try:
                with urllib.request.urlopen(endpoint + '/json/list', timeout=2) as r:
                    tabs = json.load(r)
                tab = next((t for t in tabs if t.get('type') == 'page' and 'ezcater.com' in t.get('url', '')), None)
                if tab:
                    ws = websocket.create_connection(tab['webSocketDebuggerUrl'], timeout=10, suppress_origin=True)
                    break
            except (OSError, ValueError):
                pass
            time.sleep(1)
        if ws is None:
            raise RuntimeError('Chrome did not expose the isolated sign-in tab.')
        sequence = 0

        def call(method, params=None):
            nonlocal sequence
            sequence += 1
            ws.send(json.dumps({'id': sequence, 'method': method, 'params': params or {}}))
            while True:
                response = json.loads(ws.recv())
                if response.get('id') == sequence:
                    if 'error' in response: raise RuntimeError('Browser command failed; no session saved.')
                    return response.get('result', {})

        def evaluate(expression):
            result = call('Runtime.evaluate', {'expression': expression, 'returnByValue': True})
            return result.get('result', {}).get('value')

        filled = set()
        deadline = time.monotonic() + 900
        while time.monotonic() < deadline:
            url = urlsplit(evaluate('location.href') or '')
            if url.hostname == 'partnerportal.ezcater.com' and url.path.startswith(('/orders', '/payments')):
                break
            if url.hostname in ('www.ezcater.com', 'account.ezcater.com'):
                for field, selector in [('email', 'input[name="contact[username]"], input[name="username"]'), ('password', 'input[name="password"]')]:
                    if field in filled: continue
                    expression = '''(() => { const e=document.querySelector(%s); if(!e || e.offsetParent===null)return false;
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,%s);
e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true; })()''' % (json.dumps(selector), json.dumps(config[field]))
                    if evaluate(expression):
                        filled.add(field)
                        print(field.capitalize() + ' filled. Click the sign-in/continue button yourself.', flush=True)
            time.sleep(2)
        else:
            raise RuntimeError('Login wait expired. No session was imported.')
        cookies = call('Network.getAllCookies').get('cookies', [])
        serialized = []
        for c in cookies:
            domain = c['domain']
            if domain.lstrip('.') != 'ezcater.com' and not domain.lstrip('.').endswith('.ezcater.com'):
                continue
            expires = c.get('expires', -1)
            cookie = http.cookiejar.Cookie(0,c['name'],c['value'],None,False,domain,True,domain.startswith('.'),c.get('path','/'),True,c.get('secure',True),int(expires) if expires > 0 else None,expires <= 0,None,None,{'HttpOnly':c.get('httpOnly',False)})
            fields = dict(cookie.__dict__)
            fields['rest'] = fields.pop('_rest')
            serialized.append(fields)
        state = {'accountKey': args.account, 'status': 'connected', 'cookies': serialized,
                 'userAgent': evaluate('navigator.userAgent')}
        result = node('''const fs=require('node:fs');
const {importBrowserSession}=require('./src/services/ezcaterPortal/auth/portalConnection.service');
importBrowserSession(process.argv[1],JSON.parse(fs.readFileSync(0,'utf8')))
.then(r=>console.log(JSON.stringify(r))).catch(()=>{process.exitCode=1;});''', args.account, json.dumps(state))
        print(json.dumps({'account': args.account, 'status': result['status'], 'portalAccountId': result.get('portalAccountId')}), flush=True)
        print('HTTP identity verified; session saved encrypted. No scrape, database import, or S3 upload was performed.', flush=True)
    finally:
        if ws: ws.close()
        process.terminate()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Stopped: ' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__), flush=True)
        sys.exit(1)
