import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('budget', Path(__file__).parents[1] / 'budget.py')
budget = importlib.util.module_from_spec(spec)
spec.loader.exec_module(budget)


class BudgetTests(unittest.TestCase):
    def test_reserved_operations_cannot_exceed_total_limit(self):
        with tempfile.TemporaryDirectory() as directory:
            tracker = budget.Budget(Path(directory) / 'cost.json')
            tracker.reserve('services', '0.50')
            tracker.reserve('pilot', '1.00')
            with self.assertRaisesRegex(ValueError, 'exceeds'):
                tracker.reserve('extra', '0.51')
            tracker.settle('pilot', '0.02', {'query_ids': []})
            resumed = budget.Budget(tracker.path)
            resumed.reserve('retry', '1.00')
            self.assertEqual(resumed.total(), budget.Decimal('1.52'))

    def test_each_dml_minimum_is_counted_once_including_failed_queries(self):
        executions = [dict(QueryExecutionId='a', StatementType='DML', Statistics={'DataScannedInBytes': 1}),
                      dict(QueryExecutionId='b', StatementType='DDL'),
                      dict(QueryExecutionId='c', StatementType='DML', Status={'State': 'FAILED'})]
        result = budget.athena_cost(executions + executions)
        self.assertEqual(result['query_count'], 3)
        self.assertEqual(result['scanned_bytes'], 1)
        self.assertEqual(result['billable_bytes'], 20 * budget.MIB)


if __name__ == '__main__':
    unittest.main()
