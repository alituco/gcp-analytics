import hashlib
import pathlib
import unittest

class SalesPreservationTest(unittest.TestCase):
    def test_existing_sales_code_is_unchanged(self):
        source=(pathlib.Path(__file__).resolve().parents[1]/"lambda_function.py").read_text()
        original=source.split("\n\n# The existing scheduled serving job also maintains the search catalogue.")[0]
        original=original.replace("def sync_existing_sales(event, context):", "def lambda_handler(event, context):", 1)
        self.assertEqual(hashlib.sha256(original.encode()).hexdigest(), 'aa98cdd342cc190eca31b677aac8a5e1db5449f915806a1efed3f1be80699b41')
