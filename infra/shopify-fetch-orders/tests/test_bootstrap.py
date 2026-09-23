import importlib.util
from pathlib import Path
import unittest
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


spec = importlib.util.spec_from_file_location(
    "handler", Path(__file__).resolve().parents[1] / "src" / "handler.py"
)
handler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handler)


class BootstrapTests(unittest.TestCase):
    def test_never_reports_success_or_echoes_payload(self):
        for event in ({}, {"mode": "fetch", "secret": "do-not-echo"}, None):
            with self.subTest(event_type=type(event).__name__):
                with self.assertRaisesRegex(RuntimeError, "NOT_CONFIGURED") as error:
                    handler.lambda_handler(event, None)
                self.assertNotIn("do-not-echo", str(error.exception))


if __name__ == "__main__":
    unittest.main()
