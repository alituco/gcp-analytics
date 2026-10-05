"""Offline checks for the copy-paste administrator handoff."""
import json
from pathlib import Path
import re
import unittest


DOC = Path(__file__).resolve().parents[1] / 'ADMIN_SETUP.md'


class AdminSetupTests(unittest.TestCase):
    def setUp(self):
        self.policies = [json.loads(block) for block in
                         re.findall(r'```json\n(.*?)\n```', DOC.read_text(), re.S)]

    def test_all_five_policies_parse(self):
        self.assertEqual(len(self.policies), 5)
        for policy in self.policies:
            self.assertEqual(policy['Version'], '2012-10-17')
            self.assertTrue(policy['Statement'])

    def test_runtime_does_not_write_source_tables_or_catalog(self):
        runtime = self.policies[1]
        actions = set()
        for statement in runtime['Statement']:
            action = statement['Action']
            actions.update([action] if isinstance(action, str) else action)
        self.assertIn('athena:GetQueryResults', actions)
        self.assertNotIn('athena:GetQueryResultsStream', actions)
        self.assertEqual({x for x in actions if x.startswith('s3:')},
                         {'s3:GetObject', 's3:ListBucket', 's3:GetBucketLocation',
                          's3:PutObject', 's3:AbortMultipartUpload'})
        self.assertEqual({x for x in actions if x.startswith('glue:')},
                         {'glue:GetTable', 'glue:GetDatabase'})
        for statement in runtime['Statement']:
            action = statement['Action']
            action = [action] if isinstance(action, str) else action
            if set(action) & {'s3:PutObject', 's3:AbortMultipartUpload'}:
                self.assertEqual(statement['Resource'],
                                 'arn:aws:s3:::gcp-lake-dev/athena_results/*')

    def test_result_access_matches_dunn(self):
        statements = {s['Sid']: s for s in self.policies[1]['Statement']}
        self.assertEqual(set(statements['ReadWriteAthenaResults']['Action']),
                         {'s3:GetObject', 's3:PutObject', 's3:AbortMultipartUpload'})
        listing = statements['ListAthenaResultsPrefix']
        self.assertEqual(listing['Resource'], 'arn:aws:s3:::gcp-lake-dev')
        self.assertEqual(listing['Condition']['StringLike']['s3:prefix'],
                         ['athena_results', 'athena_results/*'])

    def test_scheduler_targets_only_agreed_function(self):
        statement = self.policies[2]['Statement'][0]
        self.assertEqual(statement['Action'], 'lambda:InvokeFunction')
        self.assertEqual(statement['Resource'],
                         'arn:aws:lambda:us-west-1:377790490017:function:shopify_serving_sync_neondb')

    def test_scheduler_trust_scoped_to_account_and_group(self):
        condition = self.policies[3]['Statement'][0]['Condition']['StringEquals']
        self.assertEqual(condition['aws:SourceAccount'], '377790490017')
        self.assertEqual(condition['aws:SourceArn'],
                         'arn:aws:scheduler:us-west-1:377790490017:schedule-group/default')

    def test_passrole_is_service_scoped(self):
        statements = self.policies[4]['Statement']
        self.assertEqual(len(statements), 2)
        services = set()
        for statement in statements:
            self.assertEqual(statement['Action'], 'iam:PassRole')
            self.assertNotIn('*', statement['Resource'])
            services.add(statement['Condition']['StringEquals']['iam:PassedToService'])
        self.assertEqual(services, {'lambda.amazonaws.com', 'scheduler.amazonaws.com'})


if __name__ == '__main__':
    unittest.main()
