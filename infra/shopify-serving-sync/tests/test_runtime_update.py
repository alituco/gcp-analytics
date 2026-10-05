"""The deployment must not overwrite unreviewed code/configuration."""
import base64
from copy import deepcopy
import hashlib
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import update_runtime


class UpdateRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.session = Mock()
        self.sts = Mock()
        self.client = Mock()
        self.session.client.side_effect = lambda service, **kwargs: self.sts if service == 'sts' else self.client
        self.sts.get_caller_identity.return_value = {'Account': update_runtime.ACCOUNT}
        self.before = {'FunctionArn': f'arn:aws:lambda:{update_runtime.REGION}:{update_runtime.ACCOUNT}:function:{update_runtime.NAME}',
                       'Role': update_runtime.ROLE, 'Runtime': 'python3.12', 'Handler': 'worker.handler',
                       'Architectures': ['arm64'], 'State': 'Active', 'LastUpdateStatus': 'Successful',
                       'CodeSha256': 'reviewed', 'RevisionId': 'old-revision',
                       'Environment': {'Variables': {'SYNC_ENABLED': 'true'}}}
        self.client.get_function_configuration.return_value = self.before

    def test_changed_code_or_wrong_target_never_updates(self):
        for field, value in [('CodeSha256', 'someone-elses-code'), ('Role', 'different-role'),
                             ('FunctionArn', 'different-account-or-region'), ('LastUpdateStatus', 'InProgress')]:
            with self.subTest(field=field):
                current = deepcopy(self.before); current[field] = value
                self.client.get_function_configuration.return_value = current
                with self.assertRaises(ValueError):
                    update_runtime.update(self.session, b'new-package', 'reviewed')
                self.client.update_function_code.assert_not_called()

    def test_code_update_uses_revision_guard_and_preserves_configuration(self):
        after = deepcopy(self.before)
        after.update(CodeSha256=base64.b64encode(hashlib.sha256(b'new-package').digest()).decode(),
                     RevisionId='new-revision')
        self.client.get_function_configuration.side_effect = [self.before, after]
        result = update_runtime.update(self.session, b'new-package', 'reviewed')
        self.client.update_function_code.assert_called_once_with(
            FunctionName=update_runtime.NAME, ZipFile=b'new-package', RevisionId='old-revision', Publish=False)
        self.client.update_function_configuration.assert_not_called()
        self.assertTrue(result['configuration_unchanged'])

    def test_concurrent_configuration_change_is_reported(self):
        after = deepcopy(self.before)
        after.update(CodeSha256=base64.b64encode(hashlib.sha256(b'new-package').digest()).decode(),
                     Environment={'Variables': {'SYNC_ENABLED': 'false'}})
        self.client.get_function_configuration.side_effect = [self.before, after]
        with self.assertRaisesRegex(ValueError, 'configuration changed'):
            update_runtime.update(self.session, b'new-package', 'reviewed')


if __name__ == '__main__':
    unittest.main()
