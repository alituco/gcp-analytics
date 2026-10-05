import base64
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from source import verify_views, FINANCIAL_CANONICAL_ORDER_VIEW_HASH


class CanonicalFinancialViewTests(unittest.TestCase):
    def test_reviewed_live_view_is_accepted_but_changed_definition_is_rejected(self):
        sql = (ROOT / 'tests/fixtures/financial_orders_canonical.sql').read_text()
        self.assertEqual(hashlib.sha256(' '.join(sql.split()).encode()).hexdigest(),
                         FINANCIAL_CANONICAL_ORDER_VIEW_HASH)
        sys.path.insert(0, str(ROOT.parent / 'shopify-raw-to-bronze'))
        from silver import items_select
        def table(**args):
            text = sql if args['Name'] == 'shopify_api_orders_current_v1' else items_select()
            encoded = base64.b64encode(json.dumps({'originalSql': text}).encode()).decode()
            return {'Table': {'TableType': 'VIRTUAL_VIEW', 'ViewOriginalText': '/* Presto View: ' + encoded + ' */'}}
        glue = Mock()
        glue.get_table.side_effect = table
        verify_views(glue)
        sql = sql.replace('financial_history_rank = 1', 'financial_history_rank = 2')
        with self.assertRaisesRegex(ValueError, 'definition changed'):
            verify_views(glue)


if __name__ == '__main__':
    unittest.main()
