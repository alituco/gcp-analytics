from __future__ import annotations

import importlib.util
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import ModuleType
from unittest import mock

from selenium.common.exceptions import WebDriverException


REPO_ROOT = Path(__file__).resolve().parents[2]


def load_script(module_name: str, relative_path: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, REPO_ROOT / relative_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {relative_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


host_service = load_script(
    "plum_runtime_test_host_service",
    "plum_scraping/scripts/rusty_plum_host_service.py",
)
session_helper = load_script(
    "plum_runtime_test_session_helper",
    "plum_scraping/scripts/plumpos_get_session_chrome.py",
)
sales_scraper = load_script(
    "plum_runtime_test_sales_scraper",
    "plum_scraping/scripts/fetch_daily_sales.py",
)
labor_scraper = load_script(
    "plum_runtime_test_labor_scraper",
    "plum_scraping/scripts/fetch_daily_labor.py",
)


class HostRequestQueueTests(unittest.TestCase):
    def test_serializes_and_prioritizes_rusty(self) -> None:
        queue = host_service.HostRequestQueue()
        active = queue.acquire(label="active", priority=0, timeout_sec=1)
        self.assertEqual(active["queuedAhead"], 0)

        order: list[str] = []
        ready = threading.Barrier(3)

        def run(label: str, priority: int) -> None:
            ready.wait()
            queue.acquire(label=label, priority=priority, timeout_sec=2)
            order.append(label)
            queue.release(label=label)

        dunn = threading.Thread(target=run, args=("dunn", 1))
        rusty = threading.Thread(target=run, args=("rusty", 0))
        dunn.start()
        rusty.start()
        ready.wait()
        deadline = time.monotonic() + 1
        while time.monotonic() < deadline:
            with queue._condition:
                if len(queue._waiting) == 2:
                    break
            time.sleep(0.01)
        else:
            self.fail("queued requests did not both reach the host queue")
        queue.release(label="active")
        dunn.join(timeout=2)
        rusty.join(timeout=2)

        self.assertFalse(dunn.is_alive())
        self.assertFalse(rusty.is_alive())
        self.assertEqual(order, ["rusty", "dunn"])

    def test_queue_wait_timeout_does_not_block_following_work(self) -> None:
        queue = host_service.HostRequestQueue()
        queue.acquire(label="active", priority=0, timeout_sec=1)
        with self.assertRaises(host_service.HostQueueTimeoutError):
            queue.acquire(label="timed-out", priority=1, timeout_sec=0.02)
        queue.release(label="active")
        queue.acquire(label="next", priority=0, timeout_sec=1)
        queue.release(label="next")


class BrowserProfileGuardTests(unittest.TestCase):
    def test_detects_locked_sso_account(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://growthsso.altametrics.com/hwsso/#/login"
        driver.execute_script.return_value = (
            "Your account is temporarily locked after 5 failed login attempts."
        )

        result = session_helper.detect_sso_auth_failure(driver)

        self.assertEqual(result, "the Plum SSO account is temporarily locked")

    def test_ignores_normal_sso_login_page(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://growthsso.altametrics.com/hwsso/#/login"
        driver.execute_script.return_value = "Email ID Password Remember Me Login"

        self.assertIsNone(session_helper.detect_sso_auth_failure(driver))

    def test_profile_lock_releases_for_next_helper(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            lock_path = Path(tmp_dir) / "browser.lock"
            first = session_helper.acquire_browser_profile_lock(lock_path, 1)
            try:
                with self.assertRaises(TimeoutError):
                    session_helper.acquire_browser_profile_lock(lock_path, 0.02)
            finally:
                session_helper.release_browser_profile_lock(first, lock_path)

            second = session_helper.acquire_browser_profile_lock(lock_path, 1)
            session_helper.release_browser_profile_lock(second, lock_path)

    def test_driver_starts_with_verbose_log_configuration(self) -> None:
        fake_driver = object()
        fake_service = object()
        with (
            tempfile.TemporaryDirectory() as tmp_dir,
            mock.patch.object(
                session_helper.ChromeDriverManager,
                "install",
                return_value="/tmp/chromedriver",
            ),
            mock.patch.object(
                session_helper,
                "Service",
                return_value=fake_service,
            ) as service,
            mock.patch.object(
                session_helper.webdriver,
                "Chrome",
                return_value=fake_driver,
            ) as chrome,
        ):
            log_path = Path(tmp_dir) / "chromedriver.log"
            driver = session_helper.start_driver(
                headful=True,
                window_width=1400,
                window_height=900,
                driver_log_path=log_path,
            )

        self.assertIs(driver, fake_driver)
        self.assertIs(chrome.call_args.kwargs["service"], fake_service)
        self.assertEqual(service.call_args.kwargs["log_output"], str(log_path))
        self.assertIn("--verbose", service.call_args.kwargs["service_args"])

    def test_chrome_start_retries_after_temporary_failure(self) -> None:
        fake_driver = object()
        with (
            mock.patch.object(
                session_helper,
                "start_driver",
                side_effect=[WebDriverException("temporary"), fake_driver],
            ) as start_driver,
            mock.patch.object(session_helper, "active_profile_processes", return_value=[]),
            mock.patch.object(
                session_helper,
                "wait_for_profile_processes_to_exit",
                return_value=[],
            ),
            mock.patch.object(session_helper, "remove_stale_chrome_singletons"),
            mock.patch.object(session_helper, "_driver_log_tail", return_value=""),
            mock.patch.object(session_helper, "_prune_driver_logs"),
            mock.patch.object(session_helper.time, "sleep"),
        ):
            driver, _log_path = session_helper.start_driver_with_retries(
                headful=True,
                window_width=1400,
                window_height=900,
                debugger_address=None,
                attempts=3,
                retry_seconds=0.1,
                profile_release_wait_seconds=0.1,
            )

        self.assertIs(driver, fake_driver)
        self.assertEqual(start_driver.call_count, 2)


class BatchRefreshTests(unittest.TestCase):
    def assert_single_refresh(self, module: ModuleType) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            cookies_path = Path(tmp_dir) / "cookies.json"
            headers_path = Path(tmp_dir) / "headers.json"
            cookies_path.write_text("{}", encoding="utf-8")
            headers_path.write_text("{}", encoding="utf-8")
            module._SESSION_REFRESH_ATTEMPTED = False

            with mock.patch.object(module.subprocess, "run") as run:
                first = module.maybe_refresh_session(
                    enabled=True,
                    already_refreshed=False,
                    org="rusty",
                    host="gcpu2.plumpos.com",
                    cookies_file=cookies_path,
                    headers_file=headers_path,
                    launch_url=None,
                    headful=True,
                )
                second = module.maybe_refresh_session(
                    enabled=True,
                    already_refreshed=False,
                    org="rusty",
                    host="gcpu2.plumpos.com",
                    cookies_file=cookies_path,
                    headers_file=headers_path,
                    launch_url=None,
                    headful=True,
                )

            self.assertTrue(first)
            self.assertFalse(second)
            self.assertEqual(run.call_count, 1)

    def test_sales_refreshes_once(self) -> None:
        self.assert_single_refresh(sales_scraper)

    def test_labor_refreshes_once(self) -> None:
        self.assert_single_refresh(labor_scraper)


class ChildProcessDiagnosticsTests(unittest.TestCase):
    def test_child_python_output_is_unbuffered(self) -> None:
        with mock.patch.object(host_service.subprocess, "Popen") as popen:
            process = popen.return_value
            process.stdout.__iter__.return_value = iter([])
            process.wait.return_value = 0
            host_service._run_cmd(
                [sys.executable, "-c", "print('ok')"],
                timeout_sec=5,
                label="test child environment",
            )

        self.assertEqual(popen.call_args.kwargs["env"]["PYTHONUNBUFFERED"], "1")

    def test_streamed_failure_keeps_output_tail(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "visible failure"):
            host_service._run_cmd(
                [sys.executable, "-c", "print('visible failure'); raise SystemExit(7)"],
                timeout_sec=5,
                label="test child",
            )

    def test_timeout_terminates_the_child_process_group(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "timed out"):
            host_service._run_cmd(
                [sys.executable, "-c", "import time; time.sleep(10)"],
                timeout_sec=0.05,
                label="slow child",
            )


if __name__ == "__main__":
    unittest.main()
