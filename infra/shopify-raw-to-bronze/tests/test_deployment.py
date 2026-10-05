import copy
import io
from pathlib import Path
import sys
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deploy import package, SCHEDULE, FUNCTION_ARN, SCHEDULER_ROLE
from build_zip import FILES
from enable_schedule import verify_schedule


class DeploymentTests(unittest.TestCase):
    def test_package_is_deterministic_and_code_only(self):
        self.assertEqual(package(), package())
        with zipfile.ZipFile(io.BytesIO(package())) as archive:
            self.assertEqual(set(archive.namelist()), set(FILES))
            self.assertLess(sum(i.file_size for i in archive.infolist()), 250 * 1024 * 1024)

    def test_enable_rejects_different_target_and_timing(self):
        approved = dict(Name=SCHEDULE, GroupName='default',
                        ScheduleExpression='cron(30 3 * * ? *)', ScheduleExpressionTimezone='America/Phoenix',
                        FlexibleTimeWindow={'Mode': 'OFF'},
                        Target=dict(Arn=FUNCTION_ARN, RoleArn=SCHEDULER_ROLE, Input='{"mode":"process_pending"}',
                                    RetryPolicy={'MaximumRetryAttempts': 3, 'MaximumEventAgeInSeconds': 3600}))
        verify_schedule(approved)
        other = copy.deepcopy(approved)
        other['Target']['Arn'] = 'another-function'
        with self.assertRaises(ValueError):
            verify_schedule(other)
        other = dict(approved, ScheduleExpression='rate(1 minute)')
        with self.assertRaises(ValueError):
            verify_schedule(other)


if __name__ == '__main__':
    unittest.main()
