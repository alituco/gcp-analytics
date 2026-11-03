#!/usr/bin/env python3
"""Narrow, secret-safe production idle-mode operations on the existing runner."""

import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tempfile


REPOSITORY = "alituco/gcp-analytics"
DEPLOYMENT_ROOT = Path("/opt/gcp-analytics")
FLAG = "EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED"
FLAG_LINE = re.compile(
    r"^[ \t]*(?:export[ \t]+)?" + FLAG + r"[ \t]*=[ \t]*([^\r\n]*)(?:\r?\n|$)",
    re.MULTILINE,
)


class OperationError(Exception):
    """Only fixed diagnostic codes may reach workflow output."""


def failure_code(error):
    value = str(error)
    return value if isinstance(error, OperationError) and re.fullmatch(r"[A-Z0-9_]{1,96}", value) else "OPERATION_FAILED"


def command(arguments, *, cwd=None, env=None, input_text=None, timeout=30, optional=False):
    try:
        result = subprocess.run(
            arguments, cwd=cwd, env=env, input=input_text,
            capture_output=True, text=True, timeout=timeout, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise OperationError("COMMAND_UNAVAILABLE_OR_TIMED_OUT") from None
    if result.returncode and not optional:
        raise OperationError("COMMAND_FAILED")
    return result


def flag_value(text):
    matches = list(FLAG_LINE.finditer(text))
    if len(matches) > 1:
        raise OperationError("DUPLICATE_IDLE_FLAG")
    if not matches:
        return False, False
    try:
        values = shlex.split(matches[0].group(1), comments=True, posix=True)
    except ValueError:
        values = []
    if len(values) != 1 or values[0] not in ("true", "false"):
        raise OperationError("INVALID_IDLE_FLAG")
    return values[0] == "true", True


def atomic_flag(path, value, expected):
    """Change only the allowlisted entry, preserving ownership and permissions."""
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode):
        raise OperationError("BACKEND_ENV_MUST_BE_REGULAR_FILE")
    original = path.read_bytes().decode("utf-8")
    previous, _ = flag_value(original)
    if previous != expected:
        raise OperationError("PERSISTED_FLAG_CHANGED_DURING_OPERATION")
    matches = list(FLAG_LINE.finditer(original))
    replacement = "" if value is None else FLAG + "=" + str(value).lower() + "\n"
    if matches:
        match = matches[0]
        updated = original[:match.start()] + replacement + original[match.end():]
    elif replacement:
        updated = original + ("" if not original or original.endswith("\n") else "\n") + replacement
    else:
        return
    descriptor, temporary = tempfile.mkstemp(prefix=".backend.env.ezcater-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            os.fchown(handle.fileno(), metadata.st_uid, metadata.st_gid)
            os.fchmod(handle.fileno(), stat.S_IMODE(metadata.st_mode))
            handle.write(updated.encode("utf-8"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def verify_release_context(expected, checkout):
    if not re.fullmatch(r"[a-f0-9]{40}", expected):
        raise OperationError("EXPECTED_RELEASE_MUST_BE_FULL_SHA")
    if os.environ.get("GITHUB_REF") != "refs/heads/prod":
        raise OperationError("PRODUCTION_REF_REQUIRED")
    if os.environ.get("GITHUB_REPOSITORY") != REPOSITORY:
        raise OperationError("EXPECTED_REPOSITORY_REQUIRED")
    if os.environ.get("GITHUB_SHA") != expected:
        raise OperationError("WORKFLOW_RELEASE_SHA_MISMATCH")
    if command(["git", "rev-parse", "HEAD"], cwd=checkout).stdout.strip() != expected:
        raise OperationError("CHECKOUT_RELEASE_SHA_MISMATCH")


class Operations:
    def __init__(self, expected, *, root=DEPLOYMENT_ROOT, checkout=None):
        self.expected = expected
        self.root = root
        self.checkout = checkout or Path(__file__).resolve().parent.parent
        self.environment = {
            **os.environ,
            "GCP_BACKEND_IMAGE": self.image("backend"),
        }

    def image(self, service):
        if service not in ("backend", "frontend"):
            raise OperationError("INVALID_IMAGE_SERVICE")
        return f"ghcr.io/alituco/gcp-{service}:{self.expected}"

    def docker(self, arguments, **options):
        return command(["docker", *arguments], cwd=self.root, env=self.environment, **options)

    def container(self, service):
        identity = self.docker([
            "compose", "-f", "docker-compose.yml", "-f", "deploy/ezcater.compose.yml",
            "--profile", "ezcater", "ps", "-q", service,
        ]).stdout.strip()
        if not re.fullmatch(r"[a-f0-9]{12,64}", identity):
            raise OperationError("EXPECTED_RUNNING_CONTAINER_MISSING")
        return identity

    def images(self):
        expected_ids = {}
        for service in ("backend", "frontend"):
            image = self.image(service)
            result = self.docker(["image", "inspect", image, "--format", "{{.Id}}"], optional=True)
            if result.returncode:
                # The release workflow normally pulls :prod, so its immutable
                # SHA tag may not yet exist locally. No arbitrary image input.
                self.docker(["pull", "--quiet", image], timeout=180)
                result = self.docker(["image", "inspect", image, "--format", "{{.Id}}"])
            identity = result.stdout.strip()
            if not re.fullmatch(r"sha256:[a-f0-9]{64}", identity):
                raise OperationError("INVALID_RELEASE_IMAGE_ID")
            expected_ids[service] = identity
        actual = {}
        for service in ("backend", "frontend", "ezcater-worker"):
            identity = self.container(service)
            fields = self.docker([
                "inspect", "--format", "{{.Image}} {{.State.Status}}", identity,
            ]).stdout.strip().split()
            expected_image = expected_ids["backend" if service == "ezcater-worker" else service]
            if fields != [expected_image, "running"]:
                raise OperationError("RUNNING_RELEASE_IMAGE_MISMATCH")
            actual[service] = expected_image
        return actual

    def persisted(self):
        return flag_value((self.root / "backend.env").read_bytes().decode("utf-8"))

    def runtime_flags(self, expected):
        template = ('{{range .Config.Env}}{{if or '
                    '(eq . "' + FLAG + '=true") (eq . "' + FLAG + '=false")}}'
                    '{{println .}}{{end}}{{end}}')
        for service in ("backend", "ezcater-worker"):
            actual = self.docker(["inspect", "--format", template, self.container(service)]).stdout.strip()
            if actual != FLAG + "=" + str(expected).lower():
                raise OperationError("RUNNING_IDLE_FLAG_MISMATCH")

    def probe(self):
        source = (self.checkout / "deploy/ezcater_readonly_probe.cjs").read_text()
        result = self.docker(["exec", "-i", "--workdir", "/app", self.container("backend"), "node", "-", "--local-state"], input_text=source, timeout=90)
        try:
            value = json.loads(result.stdout)
        except (ValueError, TypeError):
            raise OperationError("INVALID_READ_ONLY_PROBE_RESULT") from None
        if (not isinstance(value, dict) or value.get("schema") != "ezcater-readonly-v1"
                or value.get("ok") is not True or type(value.get("quiescent")) is not bool
                or not isinstance(value.get("local"), dict)
                or not isinstance(value["local"].get("auth"), list)
                or len(value["local"]["auth"]) != 3
                or not isinstance(value["local"].get("worker"), dict)):
            raise OperationError("READ_ONLY_PROBE_FAILED")
        allowed = ("schema", "ok", "probe", "target", "observedAt", "quiescent", "quietReasons", "flags", "local",
                   "guards", "settings", "runSummary", "openRuns", "recentRuns", "notifications",
                   "financial", "databaseWorker", "workerActivity")
        return {key: value[key] for key in allowed if key in value}

    def write_flag(self, value, expected):
        command([
            "sudo", "-n", "python3", str(Path(__file__).resolve()), "--write-flag",
            "absent" if value is None else str(value).lower(),
            str(expected).lower(),
        ])

    def deploy(self):
        command(["bash", str(self.root / "deploy/deploy_ezcater.sh")], cwd=self.root,
                env={**os.environ, "GCP_ANALYTICS_DEPLOY_ROOT": str(self.root)}, timeout=1500)

    def wake_probe(self):
        readonly = (self.checkout / "deploy/ezcater_readonly_probe.cjs").read_text()
        wake = (self.checkout / "deploy/ezcater_wake_probe.cjs").read_text()
        source = ("const auditModule={exports:{}}; (function(module,exports){\n" + readonly
                  + "\n})(auditModule,auditModule.exports); globalThis.__ezcaterReadonlyProbe=auditModule.exports;\n" + wake)
        result = self.docker(["exec", "-i", "--workdir", "/app", self.container("backend"), "node", "-"], input_text=source, timeout=90)
        try:
            value = json.loads(result.stdout)
        except (ValueError, TypeError):
            raise OperationError("INVALID_WAKE_PROBE_RESULT") from None
        if not isinstance(value, dict) or value.get("schema") != "ezcater-wake-v1" or value.get("ok") is not True:
            raise OperationError("WAKE_PROBE_FAILED")
        return value

    def execute(self, action, verify_wake=False):
        if action not in ("inspect", "enable", "disable") or (action == "disable" and verify_wake):
            raise OperationError("INVALID_OPERATION")
        verify_release_context(self.expected, self.checkout)
        previous, present = self.persisted()
        report = {"ok": True, "action": action, "expectedSha": self.expected,
                  "persistedBefore": previous, "images": self.images()}
        self.runtime_flags(previous)
        report["before"] = self.probe()
        if action != "inspect" and report["before"].get("flags", {}).get("portalEnabled") is not True:
            raise OperationError("ENABLED_PORTAL_REQUIRED")
        if action != "inspect" and not report["before"]["quiescent"]:
            raise OperationError("QUIET_STATE_REQUIRED")
        target = action == "enable" if action != "inspect" else previous
        if verify_wake and (not target or not report["before"]["quiescent"]):
            raise OperationError("QUIET_IDLE_MODE_REQUIRED_FOR_WAKE")
        changed = action != "inspect" and target != previous
        wrote_flag = False
        try:
            if changed:
                self.write_flag(target, previous)
                wrote_flag = True
                self.deploy()
                report["images"] = self.images()
                self.runtime_flags(target)
                report["after"] = self.probe()
                if not report["after"]["quiescent"]:
                    raise OperationError("POST_DEPLOY_QUIET_STATE_REQUIRED")
            if verify_wake:
                report["wake"] = self.wake_probe()
                report["after"] = self.probe()
                if not report["after"]["quiescent"]:
                    raise OperationError("POST_WAKE_QUIET_STATE_REQUIRED")
            report["persistedAfter"] = self.persisted()[0]
            if report["persistedAfter"] != target:
                raise OperationError("PERSISTED_MODE_VERIFICATION_FAILED")
            return report
        except Exception as error:
            if not changed:
                raise
            report["ok"] = False
            report["error"] = "MODE_CHANGE_FAILED"
            report["failureCode"] = failure_code(error)
            report["rollback"] = {"attempted": False, "ok": False}
            try:
                current = self.persisted()[0]
                # If a write fails after rename/fsync, detect its published
                # value. An unsuccessful pre-write must not falsely claim that
                # rollback failed merely because the prior value is intact.
                if wrote_flag or current == target:
                    report["rollback"]["attempted"] = True
                    if current != previous:
                        self.write_flag(previous if present else None, current)
                    elif not present:
                        self.write_flag(None, current)
                    self.deploy()
                    self.images()
                    self.runtime_flags(previous)
                report["rollback"]["ok"] = True
                report["persistedAfter"] = self.persisted()[0]
            except Exception as rollback_error:
                report["rollback"]["error"] = "ROLLBACK_FAILED_REQUIRES_OPERATOR"
                report["rollback"]["failureCode"] = failure_code(rollback_error)
            return report


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "--write-flag":
        value, expected = sys.argv[2:]
        if value not in ("true", "false", "absent") or expected not in ("true", "false"):
            raise OperationError("INVALID_FLAG_WRITE")
        atomic_flag(DEPLOYMENT_ROOT / "backend.env", None if value == "absent" else value == "true", expected == "true")
        return {"ok": True}
    if len(sys.argv) != 1:
        raise OperationError("INVALID_OPERATION_ARGUMENTS")
    verify_wake = os.environ.get("EZCATER_VERIFY_WAKE", "false")
    if verify_wake not in ("true", "false"):
        raise OperationError("INVALID_WAKE_OPTION")
    return Operations(os.environ.get("EZCATER_EXPECTED_RELEASE_SHA", "")).execute(
        os.environ.get("EZCATER_OPERATION", "inspect"), verify_wake == "true",
    )


if __name__ == "__main__":
    try:
        report = main()
    except OperationError as error:
        report = {"ok": False, "error": failure_code(error)}
    except Exception:
        report = {"ok": False, "error": "OPERATION_FAILED_WITHOUT_PRIVATE_DETAILS"}
    print(json.dumps(report, separators=(",", ":")))
    sys.exit(0 if report["ok"] else 1)
