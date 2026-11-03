import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[5]
SPEC = importlib.util.spec_from_file_location("ezcater_operations", ROOT / "deploy/ezcater_operations.py")
operations = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(operations)
SHA = "a" * 40


class FixtureOperations(operations.Operations):
    def __init__(self, root):
        super().__init__(SHA, root=root, checkout=ROOT)
        self.calls = []
        self.quiet = True
        self.deploy_failures = 0
        self.wake_failure = False

    def images(self):
        self.calls.append("images")
        return {"backend": "sha256:" + "b" * 64}

    def runtime_flags(self, expected):
        self.calls.append(("runtime_flags", expected))

    def probe(self):
        self.calls.append("probe")
        return {"ok": True, "quiescent": self.quiet, "flags": {"portalEnabled": True}}

    def write_flag(self, value, expected):
        self.calls.append(("write", value, expected))
        operations.atomic_flag(self.root / "backend.env", value, expected)

    def deploy(self):
        self.calls.append("deploy")
        if self.deploy_failures:
            self.deploy_failures -= 1
            raise operations.OperationError("COMMAND_FAILED")

    def wake_probe(self):
        self.calls.append("wake")
        if self.wake_failure:
            raise operations.OperationError("WAKE_PROBE_FAILED")
        return {"schema": "ezcater-wake-v1", "ok": True}


class OperationsTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ec-operations-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.env = self.root / "backend.env"
        self.original = "SECRET=fixture-private\nUNRELATED=$(do-not-execute)\n" + operations.FLAG + "=false\n"
        self.env.write_text(self.original)
        self.env.chmod(0o640)

    def execute(self, fixture, action="enable", verify_wake=False):
        with patch.object(operations, "verify_release_context"):
            return fixture.execute(action, verify_wake)

    def test_atomic_flag_preserves_other_bytes_owner_and_mode(self):
        before = self.env.stat()
        operations.atomic_flag(self.env, True, False)
        self.assertEqual(self.env.read_text(), self.original.replace("=false", "=true"))
        after = self.env.stat()
        self.assertEqual((before.st_uid, before.st_gid, stat.S_IMODE(before.st_mode)),
                         (after.st_uid, after.st_gid, stat.S_IMODE(after.st_mode)))
        operations.atomic_flag(self.env, False, True)
        self.assertEqual(self.env.read_text(), self.original)
        self.assertEqual(list(self.root.glob(".backend.env.ezcater-*")), [])

    def test_absent_flag_can_be_restored_and_conflicts_fail_closed(self):
        self.env.write_text("SECRET=fixture-private\n")
        operations.atomic_flag(self.env, True, False)
        operations.atomic_flag(self.env, None, True)
        self.assertEqual(self.env.read_text(), "SECRET=fixture-private\n")
        self.env.write_text(self.original + operations.FLAG + "=true\n")
        with self.assertRaisesRegex(operations.OperationError, "DUPLICATE_IDLE_FLAG"):
            operations.atomic_flag(self.env, True, False)
        self.env.write_text(self.original)
        with self.assertRaisesRegex(operations.OperationError, "PERSISTED_FLAG_CHANGED"):
            operations.atomic_flag(self.env, False, True)
        self.assertEqual(self.env.read_text(), self.original)

    def test_ref_repository_workflow_sha_and_checkout_sha_are_required(self):
        environment = {"GITHUB_REF": "refs/heads/prod", "GITHUB_REPOSITORY": operations.REPOSITORY,
                       "GITHUB_SHA": SHA}
        good = subprocess.CompletedProcess([], 0, SHA + "\n", "")
        with patch.dict(os.environ, environment, clear=True), patch.object(operations, "command", return_value=good):
            operations.verify_release_context(SHA, ROOT)
            for key, value in [("GITHUB_REF", "refs/heads/dev"), ("GITHUB_REPOSITORY", "outside/repo"),
                               ("GITHUB_SHA", "b" * 40)]:
                with patch.dict(os.environ, {key: value}):
                    with self.assertRaises(operations.OperationError):
                        operations.verify_release_context(SHA, ROOT)
            with self.assertRaises(operations.OperationError):
                operations.verify_release_context("$(private)", ROOT)
        with patch.dict(os.environ, environment, clear=True), patch.object(operations, "command", return_value=subprocess.CompletedProcess([], 0, "b" * 40, "")):
            with self.assertRaisesRegex(operations.OperationError, "CHECKOUT_RELEASE_SHA_MISMATCH"):
                operations.verify_release_context(SHA, ROOT)

    def test_inspect_never_writes_or_deploys_and_active_state_blocks_mode_change(self):
        fixture = FixtureOperations(self.root)
        fixture.quiet = False
        self.assertTrue(self.execute(fixture, "inspect")["ok"])
        with self.assertRaisesRegex(operations.OperationError, "QUIET_STATE_REQUIRED"):
            self.execute(fixture)
        self.assertNotIn("deploy", fixture.calls)
        self.assertFalse(any(isinstance(call, tuple) and call[0] == "write" for call in fixture.calls))
        self.assertEqual(self.env.read_text(), self.original)

    def test_enable_verifies_before_mutation_and_after_deploy(self):
        fixture = FixtureOperations(self.root)
        result = self.execute(fixture, verify_wake=True)
        self.assertTrue(result["ok"])
        self.assertTrue(result["persistedAfter"])
        self.assertEqual(fixture.calls[:3], ["images", ("runtime_flags", False), "probe"])
        self.assertEqual(fixture.calls[3:8], [("write", True, False), "deploy", "images", ("runtime_flags", True), "probe"])
        self.assertIn("wake", fixture.calls)
        self.assertNotIn("fixture-private", json.dumps(result))

    def test_failed_activation_restores_prior_flag_and_reports_failure(self):
        fixture = FixtureOperations(self.root)
        fixture.deploy_failures = 1
        result = self.execute(fixture)
        self.assertFalse(result["ok"])
        self.assertEqual(result["failureCode"], "COMMAND_FAILED")
        self.assertEqual(result["rollback"], {"attempted": True, "ok": True})
        self.assertEqual(self.env.read_text(), self.original)
        self.assertEqual(fixture.calls.count("deploy"), 2)

    def test_failed_wake_proof_is_also_an_activation_failure(self):
        fixture = FixtureOperations(self.root)
        fixture.wake_failure = True
        result = self.execute(fixture, verify_wake=True)
        self.assertFalse(result["ok"])
        self.assertTrue(result["rollback"]["ok"])
        self.assertEqual(self.env.read_text(), self.original)

    def test_failed_rollback_is_explicit_without_private_subprocess_output(self):
        fixture = FixtureOperations(self.root)
        fixture.deploy_failures = 2
        result = self.execute(fixture)
        self.assertFalse(result["ok"])
        self.assertFalse(result["rollback"]["ok"])
        self.assertEqual(result["rollback"]["error"], "ROLLBACK_FAILED_REQUIRES_OPERATOR")
        self.assertNotIn("fixture-private", json.dumps(result))

    def test_running_image_mismatch_fails_before_any_mutation(self):
        fixture = operations.Operations(SHA, root=self.root, checkout=ROOT)
        calls = []
        def docker(arguments, **_options):
            calls.append(arguments)
            if arguments[:2] == ["image", "inspect"]:
                return subprocess.CompletedProcess([], 0, "sha256:" + "b" * 64, "")
            if arguments[0] == "compose":
                return subprocess.CompletedProcess([], 0, "c" * 64, "")
            return subprocess.CompletedProcess([], 0, "sha256:" + "d" * 64 + " running", "")
        fixture.docker = docker
        with self.assertRaisesRegex(operations.OperationError, "RUNNING_RELEASE_IMAGE_MISMATCH"):
            fixture.images()
        self.assertTrue(all("pull" not in call for call in calls))
        self.assertEqual(self.env.read_text(), self.original)

    def test_probe_requires_local_schema_and_discards_unrecognized_output_fields(self):
        fixture = operations.Operations(SHA, root=self.root, checkout=ROOT)
        value = {"schema": "ezcater-readonly-v1", "ok": True, "quiescent": True,
                 "local": {"auth": [{}, {}, {}], "worker": {}}, "private": "fixture-private"}
        def docker(arguments, **_options):
            if arguments[0] == "compose":
                return subprocess.CompletedProcess([], 0, "c" * 64, "")
            self.assertEqual(arguments[-3:], ["node", "-", "--local-state"])
            return subprocess.CompletedProcess([], 0, json.dumps(value), "")
        fixture.docker = docker
        self.assertNotIn("private", fixture.probe())
        del value["local"]
        with self.assertRaisesRegex(operations.OperationError, "READ_ONLY_PROBE_FAILED"):
            fixture.probe()

    def test_combined_wake_stdin_is_valid_javascript_without_running_it(self):
        fixture = operations.Operations(SHA, root=self.root, checkout=ROOT)
        def docker(arguments, **options):
            if arguments[0] == "compose":
                return subprocess.CompletedProcess([], 0, "c" * 64, "")
            source = options["input_text"]
            self.assertIn("globalThis.__ezcaterReadonlyProbe=auditModule.exports", source)
            checked = subprocess.run(["node", "--check", "-"], input=source,
                                     capture_output=True, text=True, timeout=10)
            self.assertEqual(checked.returncode, 0, checked.stderr)
            return subprocess.CompletedProcess([], 0, '{"schema":"ezcater-wake-v1","ok":true}', "")
        fixture.docker = docker
        self.assertTrue(fixture.wake_probe()["ok"])

    def test_production_operations_and_deploys_share_noncancelling_lock(self):
        for name in ["deploy.yml", "ezcater-operations.yml"]:
            source = (ROOT / ".github/workflows" / name).read_text()
            self.assertIn("group: deploy-prod", source)
            self.assertIn("cancel-in-progress: false", source)
        source = (ROOT / ".github/workflows/ezcater-operations.yml").read_text()
        self.assertIn("if: github.ref == 'refs/heads/prod'", source)
        self.assertIn("default: inspect", source)
        self.assertNotIn("${{ inputs.", source.split("run:")[-1])

    def test_failure_codes_never_include_arbitrary_error_details(self):
        self.assertEqual(operations.failure_code(RuntimeError("fixture-private")), "OPERATION_FAILED")
        self.assertEqual(operations.failure_code(operations.OperationError("private path /value")), "OPERATION_FAILED")
        self.assertEqual(operations.failure_code(operations.OperationError("WAKE_PROBE_FAILED")), "WAKE_PROBE_FAILED")


if __name__ == "__main__":
    unittest.main()
