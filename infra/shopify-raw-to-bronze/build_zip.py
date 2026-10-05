"""Build a code-only Lambda ZIP locally; boto3 comes from the Python runtime."""

import argparse
from pathlib import Path
import zipfile

FILES = ('worker.py', 'athena_runtime.py', 'schema.py', 'transform.py', 'fulfillments.py',
         'financial_snapshots.py')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    # Exclusive creation prevents accidental artifact replacement.
    with zipfile.ZipFile(args.output, 'x', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in FILES:
            archive.write(root / name, name)
    print(f'{args.output}: {args.output.stat().st_size} compressed bytes; '
          f'{sum((root / name).stat().st_size for name in FILES)} uncompressed bytes')


if __name__ == '__main__':
    main()
