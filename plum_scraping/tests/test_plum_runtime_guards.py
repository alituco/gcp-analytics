from __future__ import annotations

import importlib.util
import io
import json
import os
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
toast_metrics = sys.modules["fetch_toast_daily_metrics"]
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


class MooyahHostTests(unittest.TestCase):
    def test_http_requires_mapped_store_selection_before_entering_queue(self) -> None:
        for selection in (None, [], ["other-356"], [-356], [999999]):
            with self.subTest(selection=selection):
                body = {"busi_date": "2026-03-06"}
                if selection is not None:
                    body["store_ids"] = selection
                request = json.dumps(body).encode()
                handler = mock.Mock()
                handler.path = "/mooyah_plum_daily_sales_report"
                handler.headers = {"Content-Length": str(len(request))}
                handler.rfile = io.BytesIO(request)
                with mock.patch.object(host_service._request_queue, "acquire") as acquire:
                    host_service.Handler.do_POST(handler)
                self.assertEqual(handler._write_json.call_args.args[0], 400)
                acquire.assert_not_called()

    def test_mooyah_all_stores_passes_live_discovery_flag_without_static_mapping(self) -> None:
        def finish(cmd, **kwargs):
            self.assertIn("--all-stores", cmd)
            self.assertNotIn("--mapping", cmd)
            self.assertNotIn("--stores", cmd)
            Path(cmd[cmd.index("--output") + 1]).write_text('{"stores":[]}')

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(host_service, "MOOYAH_SESSION_DIR", Path(tmp)),
            mock.patch.object(host_service, "MOOYAH_MAPPING_FILE", Path(tmp) / "absent"),
            mock.patch.object(host_service, "_run_cmd", side_effect=finish),
            mock.patch.object(host_service, "_run_session_helper"),
        ):
            self.assertEqual(host_service._run_mooyah_daily_sales_fetch(
                "03/06/2026", None, 1, all_stores=True), {"stores":[]})

    def test_all_stores_and_explicit_scope_are_mutually_exclusive(self) -> None:
        for body in ({"all_stores": True, "store_ids": [356]},
                     {"all_stores": True, "store_ids": []}, {"all_stores": "true"}):
            with self.subTest(body=body):
                request = json.dumps({**body, "busi_date": "2026-03-06"}).encode()
                handler = mock.Mock()
                handler.path = "/mooyah_plum_daily_sales_report"
                handler.headers = {"Content-Length": str(len(request))}
                handler.rfile = io.BytesIO(request)
                with mock.patch.object(host_service._request_queue, "acquire") as acquire:
                    host_service.Handler.do_POST(handler)
                self.assertEqual(handler._write_json.call_args.args[0], 400)
                acquire.assert_not_called()

    def test_expired_session_refreshes_only_mooyah_once(self) -> None:
        def expire(cmd, **kwargs):
            Path(cmd[cmd.index("--output") + 1]).write_text('{"sessionExpired":true}')

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            for name in ("cookies.json", "headers.json"):
                (base / name).touch()
            with (
                mock.patch.object(host_service, "MOOYAH_SESSION_DIR", base),
                mock.patch.object(host_service, "_run_cmd", side_effect=expire) as fetch,
                mock.patch.object(host_service, "_run_session_helper") as refresh,
                self.assertRaisesRegex(RuntimeError, "one refresh"),
            ):
                host_service._run_mooyah_daily_sales_fetch("03/06/2026", [356], 1)
            self.assertEqual(fetch.call_count, 2)
            refresh.assert_called_once_with(
                org="mooyah", cookies_file=base / "cookies.json", headers_file=base / "headers.json"
            )

    def test_credentials_are_scoped_to_mooyah_after_window_switch(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://sso.plumpos.com/hwsso/#/login"
        driver.execute_script.return_value = True
        with (
            mock.patch.dict(os.environ, {"PLUM_ALTAMETRICS_USERNAME": "other",
                                         "PLUM_ALTAMETRICS_PASSWORD": "other"}, clear=True),
            mock.patch.object(session_helper.time, "sleep"),
        ):
            self.assertTrue(session_helper.maybe_submit_sso_login(driver, org="mooyah"))
            self.assertEqual(driver.execute_script.call_args.args[1:], ("", "", ["https://sso.plumpos.com"]))
            for url in ("https://elsewhere.example/login", "http://sso.plumpos.com/hwsso/#/login"):
                driver.current_url = "https://sso.plumpos.com/hwsso/#/login"
                driver.execute_script.reset_mock()
                with mock.patch.object(session_helper, "switch_to_latest_window",
                                       side_effect=lambda d: setattr(d, "current_url", url)):
                    self.assertFalse(session_helper.maybe_submit_sso_login(driver, org="mooyah"))
                driver.execute_script.assert_not_called()

    def test_mooyah_chooser_clicks_only_named_card_and_waits_for_its_tenant(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://sso.plumpos.com/hwsso/#/context/custLangPage"
        cards = [mock.MagicMock() for _ in range(3)]
        for card, label in zip(cards, ["Dunn Brothers Coffee", "Mooyah’s Organization", "Rusty Taco"]):
            card.text = label
            card.is_displayed.return_value = True
        driver.find_elements.return_value = cards
        def finish_redirect(_):
            driver.current_url = "https://pmooyahu2.plumpos.com/mooyah01/#/launch-app"

        with mock.patch.object(session_helper.time, "sleep", side_effect=finish_redirect):
            self.assertTrue(session_helper.maybe_click_mooyah_org_card(driver))
        driver.find_elements.assert_called_once_with(session_helper.By.CSS_SELECTOR, ".org_wrap")
        cards[1].click.assert_called_once_with()
        cards[0].click.assert_not_called()
        cards[2].click.assert_not_called()

    def test_mooyah_chooser_rejects_redirect_to_other_brand_without_clicking_again(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://sso.plumpos.com/hwsso/#/context/custLangPage"
        card = mock.MagicMock()
        card.text = "Mooyah's Organization"
        driver.find_elements.return_value = [card]
        card.click.side_effect = lambda: setattr(driver, "current_url", "https://dbcu1.plumpos.com/dbc/")
        with (
            mock.patch.object(session_helper.time, "monotonic", side_effect=[0, 1, 21]),
            mock.patch.object(session_helper.time, "sleep"),
            self.assertRaisesRegex(SystemExit, "did not open the MOOYAH tenant"),
        ):
            session_helper.maybe_click_mooyah_org_card(driver)
        card.click.assert_called_once_with()

    def test_app_context_requires_mooyah_origin_and_root(self) -> None:
        for host in ("pmooyahu1.plumpos.com", "pmooyahu2.plumpos.com"):
            self.assertTrue(session_helper.is_target_org_app_context(f"https://{host}/mooyah01/", "mooyah"))
            self.assertFalse(session_helper.is_target_org_app_context(f"https://{host}/hwot007/", "mooyah"))
        self.assertFalse(session_helper.is_target_org_app_context(
            "https://gcpu1.plumpos.com/#/appRedirection?next=https://pmooyahu2.plumpos.com/mooyah01/", "mooyah"
        ))


class BrowserProfileGuardTests(unittest.TestCase):
    def test_rusty_login_recovers_once_after_landing_in_dunn(self) -> None:
        wrong_url = "https://dbcu1.plumpos.com/dbc/hwposdashboard/"
        for recovered in (True, False):
            with self.subTest(recovered=recovered), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp)
                driver = mock.MagicMock()
                driver.get.side_effect = lambda url: setattr(driver, "current_url", url)
                driver.get_cookies.return_value = [{"name": "JSESSIONID", "value": "fixture"}]
                login_destinations = iter([
                    wrong_url, session_helper.DEFAULT_LAUNCH_URL if recovered else wrong_url
                ])

                def submit(driver, **kwargs):
                    driver.current_url = next(login_destinations)
                    return True

                args = ["session", "--org", "rusty", "--profile-lock-file", str(directory / "lock"),
                        "--cookies-file", str(directory / "cookies"), "--headers-file", str(directory / "headers")]
                host = "gcpu2.plumpos.com"
                with (
                    mock.patch.object(sys, "argv", args),
                    mock.patch.object(session_helper, "start_driver_with_retries", return_value=(driver, None)),
                    mock.patch.object(session_helper, "wait_for_profile_processes_to_exit", return_value=[]),
                    mock.patch.object(session_helper, "load_dotenv", None),
                    mock.patch.object(session_helper.time, "sleep"),
                    mock.patch.object(session_helper, "detect_sso_auth_failure", return_value=None),
                    mock.patch.object(session_helper, "is_on_org_chooser_page", return_value=False),
                    mock.patch.object(session_helper, "wait_for_org_chooser_page"),
                    mock.patch.object(session_helper, "maybe_dismiss_interstitial_popup"),
                    mock.patch.object(session_helper, "maybe_accept_resolution_warning"),
                    mock.patch.object(session_helper, "maybe_click_rusty_org_card", return_value=False),
                    mock.patch.object(session_helper, "maybe_submit_sso_login", side_effect=submit) as login,
                    mock.patch.object(session_helper, "collect_csrf_candidates", return_value=["fixture"]),
                    mock.patch.object(session_helper, "read_user_agent", return_value="test"),
                    mock.patch.object(session_helper, "run_validation_probe", return_value=(host, "fixture", "hwot007")),
                ):
                    if recovered:
                        session_helper.main()
                        self.assertEqual(json.loads((directory / "headers").read_text())["host"], host)
                    else:
                        with self.assertRaisesRegex(SystemExit, "returned dbcu1.plumpos.com again"):
                            session_helper.main()
                        self.assertFalse((directory / "headers").exists())
                self.assertEqual(login.call_count, 2)
                driver.delete_all_cookies.assert_called_once()
                self.assertEqual(driver.get.call_args.args, (session_helper.SSO_URL,))

    def test_shared_credentials_are_only_used_on_recognized_sso_origins(self) -> None:
        driver = mock.MagicMock()
        for org in ("rusty", "dunn"):
            for url in ("https://another.example/#/login", "http://growthsso.altametrics.com/#/login"):
                driver.current_url = url
                self.assertFalse(session_helper.maybe_submit_sso_login(driver, org=org))
        driver.execute_script.assert_not_called()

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


class ToastStoreIsolationTests(unittest.TestCase):
    def setUp(self) -> None:
        # Never consult a developer's local Toast configuration in these tests.
        dotenv = mock.patch.object(toast_metrics, "load_dotenv", None)
        dotenv.start()
        self.addCleanup(dotenv.stop)
        env = mock.patch.dict(os.environ, {
            "TOAST_EMAIL": "d@example.invalid",
            "TOAST_PASSWORD": "fixture-D",
            "TOAST_3973_EMAIL": "e@example.invalid",
            "TOAST_3973_PASSWORD": "fixture-E",
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.profile = Path(temp.name).resolve() / "toast"
        self.workers = {
            key: toast_metrics.ToastBrowserWorker(self.profile, headful=True, store_key=key)
            for key in toast_metrics.TOAST_STORES
        }
        for worker in self.workers.values():
            self.addCleanup(worker.stop)
        workers = mock.patch.object(host_service, "_toast_workers", self.workers)
        workers.start()
        self.addCleanup(workers.stop)

    def post(self, store_key):
        guid = "00000000-0000-4000-8000-000000000001"
        payload = json.dumps({
            "business_dates": ["2026-12-15"],
            "store_key": store_key,
            "restaurant_guid": guid,
            "management_set_guid": guid,
            "restaurant_set_guid": guid,
            "report_group_id": "example",
            "report_location_token": "location-" + str(store_key),
        }).encode()
        handler = mock.Mock()
        handler.path = "/toast_daily_metrics"
        handler.headers = {"Content-Length": str(len(payload))}
        handler.rfile = io.BytesIO(payload)
        with mock.patch.object(host_service, "_missing_endpoint_dependencies", return_value=[]):
            host_service.Handler.do_POST(handler)
        return handler._write_json.call_args.args

    def test_two_profiles_reuse_only_their_own_login_and_refresh(self) -> None:
        d, e = mock.MagicMock(), mock.MagicMock()
        for driver in (d, e):
            driver.current_url = toast_metrics.TOAST_HOME_URL
            driver.execute_script.return_value = 1
        with (
            mock.patch.object(toast_metrics, "build_driver", side_effect=[d, e]) as build,
            mock.patch.object(toast_metrics, "ensure_logged_in") as login,
            mock.patch.object(toast_metrics, "capture_bearer_token", side_effect=["D", "E", "E2"]),
            mock.patch.object(
                toast_metrics, "request_sales_summary_report",
                side_effect=[{"httpStatus": s} for s in (200, 401, 200, 200, 200)],
            ) as fetch,
        ):
            for store in ("3959", "3973", "3959", "3973"):
                status, data = self.post(store)
                self.assertEqual(status, 200)
                self.assertEqual(data["storeKey"], store)
            self.assertEqual([c.args[0] for c in build.call_args_list], [
                self.profile, self.profile.with_name("toast-3973"),
            ])
            self.assertEqual(login.call_args_list, [
                mock.call(d, "d@example.invalid", "fixture-D"),
                mock.call(e, "e@example.invalid", "fixture-E"),
                mock.call(e, "e@example.invalid", "fixture-E"),
            ])
            self.assertEqual([(c.kwargs["driver"], c.kwargs["token"]) for c in fetch.call_args_list],
                             [(d, "D"), (e, "E"), (e, "E2"), (d, "D"), (e, "E2")])

    def test_report_redirect_reauthenticates_only_that_store_on_next_request(self) -> None:
        d, e = mock.MagicMock(), mock.MagicMock()
        for driver in (d, e):
            driver.current_url = toast_metrics.TOAST_HOME_URL
            driver.execute_script.return_value = 1
        ok = {"httpStatus": 200}
        redirect = toast_metrics.ToastAuthenticationRequired("login redirect")
        with (
            mock.patch.object(toast_metrics, "build_driver", side_effect=[d, e]) as build,
            mock.patch.object(toast_metrics, "ensure_logged_in") as login,
            mock.patch.object(toast_metrics, "capture_bearer_token", side_effect=["D", "E", "E2"]),
            mock.patch.object(
                toast_metrics, "request_sales_summary_report",
                side_effect=[ok, ok, redirect, ok, ok],
            ) as fetch,
        ):
            self.assertEqual(self.post("3959")[0], 200)
            self.assertEqual(self.post("3973")[0], 200)
            status, error = self.post("3973")
            self.assertEqual(status, 503)
            self.assertEqual(error["error"], "toast_authentication_required")
            self.assertEqual(error["toastBrowser"]["state"], "auth_required")
            self.assertTrue(error["toastBrowser"]["browserStarted"])
            self.assertEqual(self.post("3959")[0], 200)
            self.assertEqual(self.post("3973")[0], 200)
            self.assertEqual(build.call_count, 2)
            e.quit.assert_not_called()
            self.assertEqual([c.args[0] for c in login.call_args_list], [d, e, e])
            self.assertEqual([c.kwargs["token"] for c in fetch.call_args_list],
                             ["D", "E", "E", "D", "E2"])

    def test_unsupported_store_never_reaches_queue_or_credentials(self) -> None:
        with mock.patch.object(host_service._request_queue, "acquire") as acquire:
            for bad in ("../3959", "03973", "3973 ", "3974", 3973, "0", "", None):
                with self.subTest(store_key=bad):
                    self.assertEqual(self.post(bad)[0], 400)
                    with self.assertRaises(ValueError):
                        toast_metrics.load_credentials(bad)
            acquire.assert_not_called()

    def test_unconfigured_account_or_profile_alias_fails_before_browser_launch(self) -> None:
        with mock.patch.object(toast_metrics, "build_driver") as launch:
            for missing in ("EMAIL", "PASSWORD"):
                with mock.patch.dict(os.environ, {f"TOAST_3973_{missing}": ""}):
                    status, data = self.post("3973")
                    self.assertEqual(status, 503)
                    self.assertEqual(data["error"], "toast_credentials_missing")
                    self.assertEqual(data["toastBrowser"]["storeKey"], "3973")
                    self.assertEqual(self.workers["3959"].health_snapshot()["state"], "not_started")
            self.workers["3973"].profile_dir.symlink_to(self.profile)
            self.assertEqual(self.post("3973")[1]["error"], "toast_scope_mismatch")
            self.workers["3973"] = self.workers["3959"]
            self.assertEqual(self.post("3973")[1]["error"], "toast_scope_mismatch")
            launch.assert_not_called()

    def test_error_and_health_output_omit_driver_details_and_secrets(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://www.toasttab.com/private-example?extra=private-example"
        output = io.StringIO()
        with (
            mock.patch("sys.stdout", output),
            mock.patch.object(toast_metrics, "build_driver", return_value=driver),
            mock.patch.object(
                toast_metrics,
                "ensure_logged_in",
                side_effect=toast_metrics.ToastSecurityVerificationRequired("private-example"),
            ),
        ):
            status, error = self.post("3973")
            health = mock.Mock(path="/healthz")
            host_service.Handler.do_GET(health)
        snapshot = health._write_json.call_args.args[1]
        self.assertEqual(status, 503)
        self.assertEqual(snapshot["toastBrowser"], snapshot["toastBrowsers"]["3959"])
        self.assertEqual(error["toastBrowser"], snapshot["toastBrowsers"]["3973"])
        self.assertEqual(error["toastBrowser"]["state"], "auth_required")
        for text in ("private-example", "example.invalid", "fixture-E", str(self.profile)):
            self.assertNotIn(text, output.getvalue() + json.dumps([error, snapshot]))

    def test_report_redirects_cannot_change_store_or_business_day(self) -> None:
        page = toast_metrics.TOAST_SALES_SUMMARY_URL
        query = "?startDate=20261215&endDate=20261215"
        scope = ("3973", "20261215", "location+e")
        toast_metrics.check_report_selection(page + query + "&locations=location%2Be", *scope)
        toast_metrics.check_report_selection(page + query, "3959", "20261215", "legacy")
        for url in (
            page + query,
            page + query + "&locations=d",
            page + query + "&locations=location%2Be&locations=d",
            page + query.replace("20261215", "20261214") + "&locations=location%2Be",
            toast_metrics.TOAST_HOME_URL + query + "&locations=location%2Be",
        ):
            with self.subTest(url=url), self.assertRaises(toast_metrics.ToastScopeMismatch):
                toast_metrics.check_report_selection(url, *scope)

    def test_report_checks_actual_locations_and_dates_before_polling(self) -> None:
        guid = "00000000-0000-4000-8000-000000000001"
        restaurant = {"locationType": "RESTAURANT", "locationGuid": guid}
        summary = {
            "reportName": "sales/SalesSummary",
            "locations": [[restaurant]],
            "dateRanges": {
                "customDateRanges": [
                    {"startDateYYYYMMDD": "20261215", "endDateYYYYMMDD": "20261215"}
                ]
            },
        }

        def event(url, **fields):
            return {"message": json.dumps({"message": {
                "method": "Network.requestWillBeSent",
                "params": {"request": {"url": url, "method": "POST", **fields}},
            }})}

        base = toast_metrics.TOAST_REPORT_REQUEST_URL
        create = event(base, postData=json.dumps(summary))
        result = event(f"{base}/{guid}/results")
        second = event(f"{base}/{guid[:-1]}2/results")
        for events in ([result, create], [create, result, second], [create, result, create]):
            driver = mock.MagicMock()
            driver.get_log.return_value = events
            with self.assertRaises(toast_metrics.ToastScopeMismatch):
                toast_metrics._report_result_url_from_logs(driver, "20261215", set())
        driver = mock.MagicMock()
        driver.get_log.side_effect = [[create], [result, result]]
        observed = set()
        self.assertIsNone(toast_metrics._report_result_url_from_logs(driver, "20261215", observed))
        self.assertEqual(
            toast_metrics._report_result_url_from_logs(driver, "20261215", observed),
            (f"{base}/{guid}/results", guid),
        )

        def report(body, store_key="3973"):
            driver = mock.MagicMock()
            driver.get.side_effect = lambda url: setattr(driver, "current_url", url)
            events = [event(base, postData=json.dumps(body))] if body else []
            events.append(event(f"{base}/{guid}/results"))
            driver.get_log.side_effect = [[], events]
            return toast_metrics.request_sales_summary_report(
                driver=driver, store_key=store_key, token="fixture", user_agent="fixture",
                business_date="2026-12-15", restaurant_guid=guid, management_set_guid=guid,
                restaurant_set_guid=guid, report_group_id="example", report_location_token="e",
            )

        with mock.patch.object(toast_metrics.requests, "post") as post:
            for invalid in (
                None,
                {**summary, "reportName": "other"},
                {**summary, "locations": [[restaurant, restaurant]]},
                {**summary, "locations": [[{**restaurant, "locationGuid": guid[:-1] + "2"}]]},
                {**summary, "locations": [[{**restaurant, "locationType": "GROUP"}]]},
                {**summary, "dateRanges": {"customDateRanges": [
                    {"startDateYYYYMMDD": "20261214", "endDateYYYYMMDD": "20261215"}
                ]}},
            ):
                with self.subTest(invalid=invalid), self.assertRaises(toast_metrics.ToastScopeMismatch):
                    report(invalid)
            post.assert_not_called()
            post.return_value.status_code = 200
            post.return_value.json.return_value = {"trendsByDate": [{"yyyymmdd": 20261215}]}
            self.assertEqual(report(summary)["requestVariables"]["verifiedLocationGuid"], guid)
            self.assertNotIn("verifiedLocationGuid", report(None, "3959")["requestVariables"])

    def test_only_legacy_store_uses_resource_timing_without_ordered_log_events(self) -> None:
        driver = mock.MagicMock()
        driver.get_log.return_value = []
        driver.current_url = "https://www.toasttab.com/login"
        result = ("legacy-results", "legacy-id")
        with (
            mock.patch.object(
                toast_metrics, "_report_result_url_from_resource_timing", return_value=result
            ) as timing,
            mock.patch.object(toast_metrics, "is_security_verification_page", return_value=False),
        ):
            args = {"timeout_seconds": 1, "compact_date": "20261215"}
            with self.assertRaises(toast_metrics.ToastAuthenticationRequired):
                toast_metrics._wait_for_report_result_url(driver, **args, observed_locations={"restaurant"})
            timing.assert_not_called()
            self.assertEqual(
                toast_metrics._wait_for_report_result_url(driver, **args, observed_locations=None),
                result,
            )

    def test_cli_and_host_apply_the_same_store_binding(self) -> None:
        argv = [
            "fetch_toast_daily_metrics.py", "--store-key", "3973",
            "--profile-dir", str(self.profile), "--headful", "--business-date", "2026-12-15",
            "--restaurant-guid", "restaurant", "--management-set-guid", "management",
            "--restaurant-set-guid", "stores", "--report-group-id", "example",
            "--report-location-token", "location", "--output", str(self.profile.parent / "test.json"),
        ]
        with (
            mock.patch.object(sys, "argv", argv),
            mock.patch.dict(os.environ, {"TOAST_3973_PASSWORD": ""}),
            mock.patch.object(toast_metrics, "build_driver") as launch,
            self.assertRaises(toast_metrics.ToastCredentialsMissing),
        ):
            toast_metrics.main()
        launch.assert_not_called()

    def test_installer_has_private_profiles_and_account_specific_variables(self) -> None:
        installer = (REPO_ROOT / "plum_scraping/deploy/install_rusty_plum_host.sh").read_text()
        for key, worker in self.workers.items():
            prefix = "TOAST" if key == "3959" else f"TOAST_{key}"
            for name in ("EMAIL", "PASSWORD"):
                self.assertIn(f"  {prefix}_{name}\n", installer)
            self.assertIn(
                f"install -d -o opsgui -g opsgui -m 0700 /home/opsgui/chrome-profiles/{worker.profile_dir.name}\n",
                installer,
            )

    def test_shutdown_attempts_every_profile_even_if_first_stop_fails(self) -> None:
        with (
            mock.patch.object(host_service, "ThreadingHTTPServer"),
            mock.patch.object(host_service.signal, "signal"),
            mock.patch.object(host_service.browser_host, "close_all"),
            mock.patch.object(self.workers["3959"], "stop", side_effect=RuntimeError),
            mock.patch.object(self.workers["3973"], "stop") as stop,
        ):
            host_service.main()
        stop.assert_called_once_with()


class ToastBrowserWorkerTests(unittest.TestCase):
    def test_toast_downloads_dependency_requires_writable_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            downloads_dir = Path(tmp_dir) / "downloaded_files"
            with mock.patch.object(
                host_service,
                "SELENIUMBASE_DOWNLOADS_DIR",
                downloads_dir,
            ):
                self.assertFalse(
                    host_service._dependency_status()["toastDownloadsWritable"]
                )
                downloads_dir.mkdir()
                self.assertTrue(
                    host_service._dependency_status()["toastDownloadsWritable"]
                )

    def test_installer_creates_opsgui_owned_downloads_directory(self) -> None:
        installer = (
            REPO_ROOT / "plum_scraping/deploy/install_rusty_plum_host.sh"
        ).read_text(encoding="utf-8")
        self.assertIn(
            'install -d -o opsgui -g opsgui -m 0700 "$REPO_ROOT/downloaded_files"',
            installer,
        )

    def test_toast_driver_cache_dependency_requires_writable_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            drivers_dir = Path(tmp_dir) / "drivers"
            with mock.patch.object(
                host_service,
                "SELENIUMBASE_DRIVERS_DIR",
                drivers_dir,
            ):
                self.assertFalse(
                    host_service._dependency_status()[
                        "toastDriverCacheWritable"
                    ]
                )
                drivers_dir.mkdir()
                self.assertTrue(
                    host_service._dependency_status()[
                        "toastDriverCacheWritable"
                    ]
                )

                uc_driver = drivers_dir / "uc_driver"
                uc_driver.touch()
                real_access = host_service.os.access

                def deny_driver_write(path: object, mode: int) -> bool:
                    if Path(path) == uc_driver:
                        return False
                    return real_access(path, mode)

                with mock.patch.object(
                    host_service.os,
                    "access",
                    side_effect=deny_driver_write,
                ):
                    self.assertFalse(
                        host_service._dependency_status()[
                            "toastDriverCacheWritable"
                        ]
                    )

    def test_installer_assigns_seleniumbase_driver_cache_to_opsgui(self) -> None:
        installer = (
            REPO_ROOT / "plum_scraping/deploy/install_rusty_plum_host.sh"
        ).read_text(encoding="utf-8")
        self.assertIn(
            'chown -R opsgui:opsgui "$seleniumbase_drivers_dir"',
            installer,
        )

    def test_finds_report_result_url_from_resource_timing(self) -> None:
        driver = mock.MagicMock()
        driver.execute_script.return_value = [
            "https://www.toasttab.com/api/service/report-generator/v1/reportRequest",
            "https://www.toasttab.com/api/service/report-generator/v1/"
            "reportRequest/60b9fa36-504b-4fc0-bf98-117cdeef22fe/results",
        ]

        result = toast_metrics._report_result_url_from_resource_timing(driver)

        self.assertEqual(
            result,
            (
                "https://www.toasttab.com/api/service/report-generator/v1/"
                "reportRequest/60b9fa36-504b-4fc0-bf98-117cdeef22fe/results",
                "60b9fa36-504b-4fc0-bf98-117cdeef22fe",
            ),
        )

    def test_normalizes_report_result_url_query_string(self) -> None:
        result = toast_metrics._parse_report_result_url(
            "https://www.toasttab.com/api/service/report-generator/v1/"
            "reportRequest/60b9fa36-504b-4fc0-bf98-117cdeef22fe/results?poll=1"
        )

        self.assertEqual(
            result,
            (
                "https://www.toasttab.com/api/service/report-generator/v1/"
                "reportRequest/60b9fa36-504b-4fc0-bf98-117cdeef22fe/results",
                "60b9fa36-504b-4fc0-bf98-117cdeef22fe",
            ),
        )

    def test_reuses_one_browser_and_token_across_requests(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = toast_metrics.TOAST_HOME_URL
        driver.execute_script.side_effect = lambda script: (
            1 if script == "return 1" else "test-user-agent"
        )
        profile_lock = mock.MagicMock()

        with (
            tempfile.TemporaryDirectory() as tmp_dir,
            mock.patch.object(
                toast_metrics, "acquire_profile_lock", return_value=profile_lock
            ),
            mock.patch.object(toast_metrics, "release_profile_lock"),
            mock.patch.object(
                toast_metrics, "build_driver", return_value=driver
            ) as build_driver,
            mock.patch.object(
                toast_metrics, "load_credentials", return_value=("user", "password")
            ),
            mock.patch.object(toast_metrics, "ensure_logged_in"),
            mock.patch.object(
                toast_metrics, "capture_bearer_token", return_value="token"
            ) as capture_token,
            mock.patch.object(
                toast_metrics,
                "request_sales_summary_report",
                side_effect=lambda **kwargs: {
                    "businessDate": kwargs["business_date"],
                    "operationName": "SalesSummaryReport",
                    "requestVariables": {},
                    "httpStatus": 200,
                    "responseBody": {},
                },
            ),
        ):
            worker = toast_metrics.ToastBrowserWorker(
                Path(tmp_dir) / "profile", headful=True
            )
            request = {
                "business_dates": ["2026-08-25"],
                "store_key": "3959",
                "restaurant_guid": "restaurant",
                "management_set_guid": "management",
                "restaurant_set_guid": "restaurant-set",
                "report_group_id": "report-group",
                "report_location_token": "report-location",
            }
            first = worker.fetch_metrics(**request)
            second = worker.fetch_metrics(**request)
            health = worker.health_snapshot()
            worker.stop()

        self.assertEqual(first["results"], second["results"])
        self.assertEqual(build_driver.call_count, 1)
        self.assertEqual(capture_token.call_count, 1)
        self.assertEqual(health["state"], "ready")
        self.assertTrue(health["browserStarted"])

    def test_security_verification_keeps_browser_open_for_manual_action(self) -> None:
        driver = mock.MagicMock()
        driver.current_url = "https://www.toasttab.com/login"
        driver.execute_script.return_value = 1

        with (
            tempfile.TemporaryDirectory() as tmp_dir,
            mock.patch.object(
                toast_metrics, "acquire_profile_lock", return_value=mock.MagicMock()
            ),
            mock.patch.object(toast_metrics, "release_profile_lock"),
            mock.patch.object(toast_metrics, "build_driver", return_value=driver),
            mock.patch.object(
                toast_metrics, "load_credentials", return_value=("user", "password")
            ),
            mock.patch.object(
                toast_metrics,
                "ensure_logged_in",
                side_effect=toast_metrics.ToastSecurityVerificationRequired(
                    "manual verification required"
                ),
            ),
        ):
            worker = toast_metrics.ToastBrowserWorker(
                Path(tmp_dir) / "profile", headful=True
            )
            with self.assertRaises(toast_metrics.ToastSecurityVerificationRequired):
                worker.fetch_metrics(
                    business_dates=["2026-08-25"],
                    store_key="3959",
                    restaurant_guid="restaurant",
                    management_set_guid="management",
                    restaurant_set_guid="restaurant-set",
                    report_group_id="report-group",
                    report_location_token="report-location",
                )
            health = worker.health_snapshot()
            worker.stop()

        self.assertEqual(health["state"], "auth_required")
        self.assertTrue(health["browserStarted"])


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

    def test_new_session_is_used_for_retry_and_remaining_stores(self) -> None:
        for module in (sales_scraper, labor_scraper):
            with self.subTest(module=module.__name__), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp)
                cookie_file = directory / "cookies"
                header_file = directory / "headers"
                cookie_file.write_text('{"JSESSIONID":"old","selectedApp":"null"}')
                primary = "gcpu1.plumpos.com"
                refreshed = "gcpu2.plumpos.com"
                header_file.write_text(json.dumps({"host": primary, "selected_object_hash": {"scuPK": 4}}))

                def renew(**kwargs):
                    cookie_file.write_text('{"JSESSIONID":"new","selectedApp":"null"}')
                    header_file.write_text(json.dumps({"host": refreshed, "selected_object_hash": {"scuPK": 9}}))
                    return True

                calls = []

                def report(**kwargs):
                    context = (kwargs["payload"]["selectedObjectHash"]
                               if module is sales_scraper else kwargs["sel_hash"])
                    calls.append((kwargs["store_id"], kwargs["primary_host"],
                                  context["scuPK"], kwargs["cookie_header"]))
                    response = mock.Mock(status_code=401 if len(calls) == 1 else 200,
                                         headers={}, text="")
                    response.json.return_value = {}
                    return response, kwargs["primary_host"], "url", {}

                args = ["report", "--busi-date", "12/04/2026", "--stores", "11,12",
                        "--cookies-file", str(cookie_file), "--headers-file", str(header_file),
                        "--out-dir", tmp]
                if module is sales_scraper:
                    args += ["--report-source", "weekly"]
                with (mock.patch.object(sys, "argv", args),
                      mock.patch.object(module, "maybe_refresh_session", side_effect=renew),
                      mock.patch.object(module, "post_with_host_fallback", side_effect=report)):
                    module.main()

                self.assertEqual([(site, host, user) for site, host, user, _ in calls],
                                 [(11, primary, 4), (11, refreshed, 9), (12, refreshed, 9)])
                self.assertIn("JSESSIONID=old", calls[0][3])
                self.assertTrue(all("JSESSIONID=new" in call[3] for call in calls[1:]))

    def test_modern_context_omits_unvalidated_legacy_account_ids(self) -> None:
        legacy = {"scuPK": 91, "frnchGrpPk": 22}
        current = {"scuPK": 32, "saPK": 0, "wIndex": 4, "isSSOMultipleOrgExists": False}
        selection = sales_scraper.build_sel_hash(11, legacy, None, "report", None, current)
        self.assertEqual(selection, {**current, "ssPK": 11, "mid": "report"})
        legacy_selection = sales_scraper.build_sel_hash(11, legacy, None, "report", None)
        self.assertEqual(legacy_selection["scuPK"], 91)
        self.assertEqual(legacy_selection["frnchGrpPk"], 22)
        self.assertEqual(legacy_selection["wIndex"], 0)
        self.assertTrue(legacy_selection["isSSOMultipleOrgExists"])
        override = sales_scraper.build_sel_hash(11, legacy, 2, "report", True, current)
        self.assertEqual(override["wIndex"], 2)
        self.assertTrue(override["isSSOMultipleOrgExists"])

    def test_explicit_cluster_overrides_refreshed_session_host(self) -> None:
        _, primary, fallback = sales_scraper.report_session_context(
            {}, {"host": "gcpu1.plumpos.com"}, "gcpu2.plumpos.com", False
        )
        self.assertEqual(primary, "gcpu2.plumpos.com")
        self.assertIsNone(fallback)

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
