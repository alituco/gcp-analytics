"""Build ZIP outside the repository; only pure-Python dependencies are accepted."""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

FILES = ('worker.py','database.py','source.py','model.py','queries.py')


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--output',type=Path,required=True)
    args = p.parse_args()
    root = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix='shopify-serving-deps-') as tmp:
        deps = Path(tmp)
        subprocess.run([sys.executable,'-m','pip','install','--only-binary=:all:',
                        '--target',str(deps),'-r',str(root/'requirements.txt')],check=True)
        paths = [path for path in deps.rglob('*') if path.is_file() and '__pycache__' not in path.parts]
        if any(path.suffix in ('.so','.dylib','.dll') for path in paths):
            raise ValueError('Native dependency requires an explicit Lambda-platform build')
        with zipfile.ZipFile(args.output,'x',compression=zipfile.ZIP_DEFLATED) as archive:
            for path in paths:
                archive.write(path,str(path.relative_to(deps)))
            for name in FILES:
                archive.write(root/name,name)
    print(f'Built {args.output.stat().st_size} bytes at {args.output}')


if __name__=='__main__': main()
