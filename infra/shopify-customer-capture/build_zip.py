"""Add customer capture to an explicitly pinned deployed fetcher ZIP.

Preserves every existing order/financial/fulfillment module; only the dispatcher
and new identity modules/dependencies are changed. Output stays outside Git.
"""
import argparse
import base64
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--baseline', type=Path, required=True)
    p.add_argument('--expected-sha256', required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    if base64.b64encode(hashlib.sha256(a.baseline.read_bytes()).digest()).decode() != a.expected_sha256:
        raise ValueError('Baseline hash mismatch')
    root = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as tmp:
        deps = Path(tmp)
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--only-binary=:all:',
                        '--target', str(deps), '-r', str(root/'requirements.txt')], check=True)
        entries = {}
        with zipfile.ZipFile(a.baseline) as z:
            entries.update({name: z.read(name) for name in z.namelist() if not name.endswith('/')})
        for path in deps.rglob('*'):
            if path.is_file() and '__pycache__' not in path.parts:
                if path.suffix in ('.so', '.dylib', '.dll'):
                    raise ValueError('Unexpected native dependency')
                entries[str(path.relative_to(deps))] = path.read_bytes()
        for name in ('customer_capture.py', 'customer_database.py', 'customer_queries.py'):
            entries[name] = (root/name).read_bytes()
        entries['handler.py'] = (root.parent/'shopify-fetch-orders/src/handler.py').read_bytes()
        with zipfile.ZipFile(a.output, 'x', compression=zipfile.ZIP_DEFLATED) as z:
            for name, data in sorted(entries.items()):
                z.writestr(name, data)
    print('Built customer capture package; existing ingestion modules preserved')


if __name__ == '__main__':
    main()
