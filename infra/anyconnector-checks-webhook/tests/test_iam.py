import fnmatch
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PolicyTests(unittest.TestCase):
    def test_admin_handoff_matches_all_policy_files(self):
        document = (ROOT / "ADMIN_SETUP.md").read_text()
        blocks = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", document, re.S)]
        for path in (ROOT / "iam").glob("*.json"):
            with self.subTest(policy=path.name):
                self.assertIn(json.loads(path.read_text()), blocks)

    def test_secret_access_is_read_only_and_scoped_to_exact_planned_name(self):
        statements = json.loads((ROOT / "iam/runtime-policy.json").read_text())["Statement"]
        [permission] = [s for s in statements if s["Sid"] == "ReadAnyConnectorWebhookSecret"]
        self.assertEqual(permission["Effect"], "Allow")
        self.assertEqual(permission["Action"], "secretsmanager:GetSecretValue")
        pattern = permission["Resource"]
        prefix = "arn:aws:secretsmanager:us-east-1:377790490017:secret:"
        self.assertEqual(pattern, prefix + "anyconnector/webhook/secret-??????")
        for suffix in ("aBc123", "654321"):
            self.assertTrue(fnmatch.fnmatchcase(prefix + "anyconnector/webhook/secret-" + suffix, pattern))
        for name in ("anyconnector/webhook/secret-ab12", "anyconnector/webhook/secret-ab12345",
                     "anyconnector/webhook/secret-backup-aBc123", "rusty-taco-anyconnector/webhook/secret-aBc123"):
            self.assertFalse(fnmatch.fnmatchcase(prefix + name, pattern))


if __name__ == "__main__":
    unittest.main()
