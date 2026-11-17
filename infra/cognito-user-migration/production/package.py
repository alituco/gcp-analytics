"""Build a credential-free Node.js Lambda ZIP from the locked dependencies."""

import argparse
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1]
FILES = (
    "package.json",
    "package-lock.json",
    "production/handler.mjs",
    "src/migration.mjs",
    "src/admission.mjs",
    "src/access-test-target.mjs",
)


def package(destination):
    with tempfile.TemporaryDirectory(prefix="dashboard360-prod-build-") as directory:
        stage = Path(directory)
        for name in FILES:
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(PACKAGE / name, target)
        subprocess.run(
            ["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
            cwd=stage,
            check=True,
        )
        # Fixed timestamps and sorted file names make hashes independent of checkout mtimes.
        with destination.open("xb") as output:
            try:
                with zipfile.ZipFile(output, "w") as archive:
                    for file in sorted(stage.rglob("*")):
                        if file.is_symlink() or not file.is_file():
                            continue
                        entry = zipfile.ZipInfo(file.relative_to(stage).as_posix())
                        entry.external_attr = 0o100644 << 16
                        entry.compress_type = zipfile.ZIP_DEFLATED
                        archive.writestr(entry, file.read_bytes())
            except BaseException:
                destination.unlink()
                raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Path for a new ZIP file")
    package(parser.parse_args().output)
