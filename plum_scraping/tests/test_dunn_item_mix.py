from __future__ import annotations

import io
import json
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import fetch_dunn_item_mix as pmix
import rusty_plum_host_service as host

DAY = date(2026, 12, 8)
BISCUIT = b'<Product id="6106" ProductReferenceCd="7001" Product="TNS Biscuit" SalesQty="1" SalesAmt="2.4000"/>'
REPORT = (
    b'<Data><CollectionData/><Total date="Dec 8 2026" rootTxt="Dunn Brothers Coffee"'
    b' ident="574" hierarchy="4" stype="91"><Category ds="All Products">'
    + BISCUIT + b'</Category></Total></Data>'
)


class DunnItemMixTests(unittest.TestCase):
    def test_receives_product_reference_code_and_dollar_amount_for_one_day(self):
        session = mock.Mock()
        session.post.return_value = mock.Mock(status_code=200, content=REPORT)
        report = pmix.request_report(session, DAY)
        self.assertEqual(report, {
            "brandKey": "dunn_brothers", "startDate": "2026-12-08", "endDate": "2026-12-08",
            "rows": [{"code": "7001", "name": "TNS Biscuit", "quantity": 1, "netSales": 2.4}],
        })
        self.assertEqual(session.post.call_args.args, (f"{pmix.BI_ORIGIN}/interface.aspx",))
        self.assertEqual(session.post.call_args.kwargs["params"], {
            "id": "ProductMixDataOnly", "dir": 2, "isd": 1, "d0": 15663,
            "d1": 15663, "stype": 91, "ident": 574, "hier": 4, "vw": 1,
        })
        self.assertFalse(session.post.call_args.kwargs["allow_redirects"])

    def test_rejects_wrong_scope_missing_identity_and_duplicate_products(self):
        for before, after in (
            (b"Dec 8", b"Dec 7"),
            (b"Dunn Brothers Coffee", b"Another Brand"),
            (b'ident="574"', b'ident="22"'),
            (b"All Products", b"Drinks"),
            (b'ProductReferenceCd="7001"', b'ProductReferenceCd=""'),
            (BISCUIT, BISCUIT * 2),
            (b"2.4000", b"NaN"),
        ):
            with self.subTest(before=before), self.assertRaises(ValueError):
                pmix.parse_report(REPORT.replace(before, after), DAY)

    def test_verified_no_sales_and_zero_price_are_valid(self):
        self.assertEqual(pmix.parse_report(REPORT.replace(BISCUIT, b""), DAY)["rows"], [])
        self.assertEqual(pmix.parse_report(REPORT.replace(b"2.4000", b"0"), DAY)["rows"][0]["netSales"], 0)

    def test_store_days_validate_scope_and_keep_four_decimal_amounts(self):
        location = ("000023", 677)
        store_xml = (REPORT.replace(b"574", b"677").replace(b'stype="91"', b'stype="9"')
                     .replace(b"Dunn Brothers Coffee", b"000023").replace(b"2.4000", b"2.4037"))
        self.assertEqual(pmix.parse_daily_rows(store_xml, DAY, location)[0]["netSales"], "2.4037")
        for wrong in (("000006", 677), ("000023", 574)):
            with self.assertRaises(ValueError):
                pmix.parse_daily_rows(store_xml, DAY, wrong)
        empty = store_xml.replace(BISCUIT.replace(b"2.4000", b"2.4037"), b"")
        self.assertEqual(pmix.parse_daily_rows(empty, DAY, location), [])
        with self.assertRaises(ValueError):
            pmix.parse_daily_rows(empty.replace(b"All Products", b"Unknown"), DAY, location)

        previous = store_xml.replace(b"Dec 8", b"Dec 7")
        with (mock.patch.object(pmix, "store_hierarchy", return_value=[location]),
              mock.patch.object(pmix, "request_report_xml", side_effect=[previous, ValueError("missing scope")]) as fetch):
            batch = pmix.read_store_days(mock.Mock(), mock.Mock(), DAY)
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(batch["storeIds"], [23])
        self.assertEqual(len(batch["snapshots"]), 1)
        self.assertEqual(batch["snapshots"][0]["businessDate"], "2026-12-07")
        self.assertEqual(batch["snapshots"][0]["items"][0]["netSales"], "2.4037")
        self.assertEqual(batch["failures"], [{"storeId": 23, "businessDate": "2026-12-08", "error": "ValueError"}])

    def test_reloads_bi_cookies_after_sso_redirect(self):
        session = mock.Mock()
        session.post.side_effect = [
            mock.Mock(status_code=302, content=b""),
            mock.Mock(status_code=200, content=REPORT),
        ]
        driver = mock.Mock(current_url=pmix.BI_ORIGIN)
        driver.get_cookies.return_value = [
            {"name": "session", "value": "example", "domain": pmix.BI_HOST, "path": "/"},
            {"name": "other", "value": "other", "domain": "dbcu2.plumpos.com"},
        ]
        with mock.patch.object(pmix.time, "sleep"):
            self.assertEqual(pmix.read_signed_in_report(driver, session, DAY)["rows"][0]["code"], "7001")
        self.assertEqual(driver.get_cookies.call_count, 2)
        self.assertEqual(session.cookies.set.call_count, 2)
        session.cookies.set.assert_called_with("session", "example", domain=pmix.BI_HOST, path="/", secure=True)
        session.post.side_effect = None
        session.post.return_value = mock.Mock(status_code=200, content=b"<!doctype html><html>Sign In</html>")
        with self.assertRaises(pmix.BiSignInPending):
            pmix.request_report(session, DAY)

    def test_store_refresh_retries_the_bi_handoff_once(self):
        with mock.patch.object(pmix, "_fetch_once", side_effect=[pmix.BiHandoffTimeout(), {"storeIds": [23]}]) as fetch:
            self.assertEqual(pmix.fetch_report(DAY, Path("/tmp"), store_days=True)["storeIds"], [23])
            self.assertEqual(fetch.call_count, 2)

    def test_browser_chooses_dunn_corporate_and_opens_the_actual_bi_tile(self):
        import plumpos_get_session_chrome as auth
        from selenium.webdriver.common.by import By

        driver = mock.Mock()
        driver.current_url = auth.SSO_URL
        other = mock.Mock()
        other.text = "Other group"
        corporate = mock.Mock()
        corporate.text = "Corporate"
        tile = mock.Mock()
        tile.click.side_effect = lambda: setattr(driver, "current_url", pmix.BI_ORIGIN)

        def choose_dunn(*args, **kwargs):
            driver.current_url = "https://dbcu2.plumpos.com/dunn/"
            return True

        def visible_elements(method, selector):
            if method == By.CSS_SELECTOR:
                return [other, corporate]
            self.assertIn("BI-Reporting", selector)
            return [tile] if corporate.click.called else []

        driver.find_elements.side_effect = visible_elements
        with (
            mock.patch.object(auth, "maybe_submit_sso_login", return_value=True) as login,
            mock.patch.object(auth, "is_on_org_chooser_page", return_value=True),
            mock.patch.object(auth, "maybe_click_dunn_franchise_group", side_effect=choose_dunn) as select_org,
            mock.patch.object(auth, "detect_sso_auth_failure", return_value=None),
            mock.patch.object(auth, "maybe_dismiss_interstitial_popup"),
            mock.patch.object(auth, "switch_to_latest_window"),
            mock.patch.object(pmix.time, "sleep"),
        ):
            pmix.open_dunn_bi(driver)
        login.assert_called_once_with(driver, timeout=12, org="dunn")
        select_org.assert_called_once_with(driver, timeout=14, corporate_only=True)
        other.click.assert_not_called()
        corporate.click.assert_called_once()
        tile.click.assert_called_once()

    def test_endpoint_uses_dunn_queue_and_its_own_sso(self):
        def submit(body, path="/dunn_plum_item_mix_report"):
            handler = mock.Mock(path=path)
            data = json.dumps(body).encode()
            handler.headers = {"Content-Length": str(len(data))}
            handler.rfile = io.BytesIO(data)
            host.Handler.do_POST(handler)
            return handler._write_json.call_args.args

        with (
            mock.patch.object(host, "RUN_SESSION_HELPER", True),
            mock.patch.object(host, "_run_session_helper") as shared,
            mock.patch.object(host, "_request_queue") as queue,
            mock.patch.object(host, "_run_dunn_item_mix_fetch", return_value={"rows": []}) as fetch,
        ):
            self.assertEqual(submit({"busi_date": "2026-02-30"})[0], 400)
            self.assertEqual(submit({"busi_date": DAY.isoformat(), "store_ids": [123]})[0], 400)
            queue.acquire.assert_not_called()
            self.assertEqual(submit({"busi_date": DAY.isoformat()})[0], 200)
            self.assertEqual(queue.acquire.call_args.kwargs["priority"], 1)
            queue.release.assert_called_once()
            fetch.assert_called_once_with("12/08/2026")
            route = "/dunn_plum_store_item_mix_reports"
            self.assertEqual(submit({"busi_date": DAY.isoformat(), "store_ids": [23]}, route)[0], 400)
            self.assertEqual(submit({"busi_date": DAY.isoformat()}, route)[0], 200)
            fetch.assert_called_with("12/08/2026", store_days=True)
            shared.assert_not_called()


if __name__ == "__main__":
    unittest.main()
