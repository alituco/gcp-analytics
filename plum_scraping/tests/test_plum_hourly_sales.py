"""Rusty native hourly reports. Fixtures only, no browser or live Plum calls."""

import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fetch_plum_hourly_sales as hourly
import rusty_plum_host_service as host

PAIR = {"storeKey": "3769", "businessDate": "2026-04-12"}
SITE = 5734
CONTEXT = {"ssPK": 1000, "scuPK": 11, "wIndex": 6, "frnchGrpPk": 777}
METADATA = {"host": "gcpu2.plumpos.com", "app_root": "hwot007", "selected_object_hash": CONTEXT}
COOKIES = {"JSESSIONID": "fixture"}
BUCKET = {"index": 24, "sales": -125, "transCount": 2}
DATA = {"ssPK": SITE, "busiDate": "04/12/2026", "hrlDetailArray": [BUCKET]}


def make_client(http):
    return hourly.RustyHourlyClient(
        http, METADATA, COOKIES, full_cookie_jar=True, send_csrf_headers=False,
    )


def response(data, status=200):
    result = requests.Response()
    result.status_code = status
    result._content = json.dumps({"responseResult": {"result": {"data": data}}}).encode()
    return result


def send(body, peer='172.18.0.2'):
    handler = mock.Mock()
    handler.path = host.HOURLY_ENDPOINT
    handler.client_address = (peer, 1234)
    raw = json.dumps(body).encode()
    handler.headers = {"Content-Length": str(len(raw))}
    handler.rfile = io.BytesIO(raw)
    host.Handler.do_POST(handler)
    return handler._write_json.call_args.args


class NativeHourlyTests(unittest.TestCase):
    def test_reads_dashboard_with_authenticated_selection_and_native_hours(self):
        data = {**DATA, "hrlDetailArray": [BUCKET, {"index": 0, "sales": 0, "transCount": 0}]}
        with mock.patch.object(requests.Session, "post", return_value=response(data)) as post:
            result = hourly.fetch_batch([PAIR], {3769: SITE}, make_client)
        self.assertEqual(result["reportType"], "rusty_hourly_sales")
        self.assertEqual(result["hourlyErrors"], [])
        self.assertNotIn("fixture", json.dumps(result))
        self.assertEqual(result["hourlyReports"], [
            {**PAIR, "siteId": SITE, "hours": [
                {"hour": 0, "netCents": 0, "checks": 0},
                {"hour": 24, "netCents": -125, "checks": 2},
            ]},
        ])
        self.assertEqual(post.call_args.args[0], "https://gcpu2.plumpos.com" + hourly.DASHBOARD_PATH)
        kwargs = post.call_args.kwargs
        self.assertFalse(kwargs["allow_redirects"])
        self.assertEqual(kwargs["json"]["objectHash"], {"busiDate": "04/12/2026", "isRefresh": True})
        selected = kwargs["json"]["selectedObjectHash"]
        self.assertEqual(selected["ssPK"], SITE)
        self.assertEqual(selected["frnchGrpPk"], 777)
        self.assertEqual(selected["wIndex"], 6)

    def test_unavailable_and_invalid_reports_are_never_synthesized(self):
        for change in (
            {"ssPK": 33}, {"busiDate": "04/11/2026"}, {"hrlDetailArray": None},
            {"hrlDetailArray": [BUCKET, BUCKET]},
            {"hrlDetailArray": [dict(BUCKET, eoSiteMainPK=23)]},
            {"hrlDetailArray": [dict(BUCKET, busiDate="04/13/2026")]},
            {"hrlDetailArray": [dict(BUCKET, sales=1.25)]},
            {"hrlDetailArray": [dict(BUCKET, transCount=-1)]},
        ):
            with self.subTest(change=change), mock.patch.object(
                requests.Session, "post", return_value=response({**DATA, **change}),
            ):
                result = hourly.fetch_batch([PAIR], {3769: SITE}, make_client)
                self.assertEqual(result["hourlyReports"], [])
                self.assertEqual(result["hourlyErrors"], [{**PAIR, "reason": "invalid_report"}])

    def test_success_without_a_dated_report_is_not_zero_sales(self):
        for value in (None, {}, {"data": None}, {"data": {}}, {"data": []}):
            reply = response({})
            reply._content = json.dumps({
                "responseMsg": {"isError": False}, "responseResult": {"result": value},
            }).encode()
            with mock.patch.object(requests.Session, "post", return_value=reply):
                batch = hourly.fetch_batch([PAIR], {3769: SITE}, make_client)
            self.assertEqual(batch["hourlyReports"], [])
            self.assertEqual(batch["hourlyErrors"], [{**PAIR, "reason": "no_data"}])

    def test_only_remove_contiguous_negative_padding_when_activity_reconciles(self):
        hours = [{"index": i, "sales": 0, "transCount": 0} for i in range(-3, 24)]
        hours[10].update(sales=500, transCount=1)
        hours.append(BUCKET)
        data = {**DATA, "hrlDetailArray": hours, "sales": 375, "transCount": 3}
        with mock.patch.object(requests.Session, "post", return_value=response(data)):
            report = hourly.fetch_batch([PAIR], {3769: SITE}, make_client)["hourlyReports"][0]
        self.assertEqual([h["hour"] for h in report["hours"]], list(range(25)))
        self.assertEqual(report["hours"][-1]["netCents"], -125)
        for changed in (
            dict(data, sales=374), dict(data, transCount=2), dict(data, sales=None),
            dict(data, hrlDetailArray=hours[:23]),
            dict(data, hrlDetailArray=hours[:2]+hours[3:]),
            dict(data, hrlDetailArray=[dict(hours[0], sales=1), *hours[1:]], sales=376),
            dict(data, hrlDetailArray=[dict(hours[0], transCount=1), *hours[1:]], transCount=4),
        ):
            with self.subTest(change=changed), self.assertRaises(ValueError):
                hourly.reconcile_native_hours(changed)

    def test_fractional_cent_noise_requires_exact_daily_totals(self):
        row = {"index": 0, "sales": 237732.00000000003, "transCount": 99}
        data = {**DATA, "hrlDetailArray": [row], "sales": 237732, "transCount": 99}
        with mock.patch.object(requests.Session, "post", return_value=response(data)):
            report = hourly.fetch_batch([PAIR], {3769: SITE}, make_client)["hourlyReports"][0]
        self.assertEqual(report["hours"], [{"hour": 0, "netCents": 237732, "checks": 99}])
        for bad in (dict(data, sales=237733), dict(data, transCount=100),
                    dict(data, hrlDetailArray=[dict(row, sales=237732.01)])):
            with self.assertRaises(ValueError):
                hourly.reconcile_native_hours(bad)

    def test_empty_malformed_unmapped_and_failed_are_distinct(self):
        pairs = [dict(PAIR, storeKey=str(key)) for key in range(10, 15)]
        by_site = {10: SITE, 11: 998, 12: 997, 13: 996}
        with mock.patch.object(requests.Session, "post", side_effect=[
            response(DATA), response(dict(DATA, ssPK=998, hrlDetailArray=[])),
            response({}), requests.Timeout(),
        ]) as post:
            result = hourly.fetch_batch(pairs, by_site, make_client)
        self.assertEqual(post.call_count, 4)
        self.assertEqual(len(result["hourlyReports"]), 1)
        self.assertEqual([e["reason"] for e in result["hourlyErrors"]],
                         ["no_data", "invalid_report", "request_failed", "unmapped"])

    def test_partial_date_batch_preserves_exact_requested_pairs(self):
        def by_date(url, *, json, **kwargs):
            day = json["objectHash"]["busiDate"]
            return response(dict(DATA, busiDate=day))

        pairs = [dict(PAIR, businessDate=f"2026-04-{d}") for d in (12, 15, 19, 22, 26)]
        with mock.patch.object(requests.Session, "post", side_effect=by_date):
            result = hourly.fetch_batch(pairs, {3769: SITE}, make_client)
        self.assertCountEqual([r["businessDate"] for r in result["hourlyReports"]],
                              [p["businessDate"] for p in pairs])

    def test_wrong_tenant_never_sends_session(self):
        for change in ({"host": "pmooyahu1.plumpos.com"}, {"app_root": "dbc"}, {"selected_object_hash": {}}):
            with self.subTest(change=change), self.assertRaises(hourly.SessionExpired):
                hourly.RustyHourlyClient(
                    mock.Mock(), dict(METADATA, **change), COOKIES,
                    full_cookie_jar=True, send_csrf_headers=False,
                )

    def test_one_denied_store_does_not_discard_healthy_stores(self):
        denied = dict(PAIR, storeKey="3848")
        following = dict(denied, businessDate="2026-04-13")
        with mock.patch.object(requests.Session, "post", side_effect=[response({}, 401), response(DATA)]) as post:
            result = hourly.fetch_batch([denied, following, PAIR], {3769: SITE, 3848: 5941}, make_client)
        self.assertEqual(post.call_count, 2)
        self.assertEqual(result["hourlyReports"][0]["storeKey"], "3769")
        self.assertEqual(result["hourlyErrors"], [
            {**denied, "reason": "request_failed"}, {**following, "reason": "request_failed"},
        ])

    def test_rate_limit_stops_batch(self):
        pairs = [PAIR, dict(PAIR, storeKey="3770")]
        with mock.patch.object(requests.Session, "post", return_value=response({}, 429)) as post:
            result = hourly.fetch_batch(pairs, {3769: SITE, 3770: 44}, make_client)
        self.assertEqual(post.call_count, 1)
        self.assertEqual(result["hourlyErrors"], [{**p, "reason": "request_failed"} for p in pairs])


class HostTests(unittest.TestCase):
    def test_ambiguous_mapping_prevents_hourly_fetch(self):
        for duplicate in ({"store_id": "003769", "ssPK": 11}, {"store_id": "3770", "ssPK": SITE}):
            mapping = {"a": [{"store_id": "3769", "ssPK": SITE}, duplicate]}
            with (
                mock.patch.object(host, "_load_json", return_value=mapping),
                mock.patch.object(host, "_run_session_helper") as refresh,
                self.assertRaisesRegex(RuntimeError, "Ambiguous"),
            ):
                host._run_hourly_sales_fetch([PAIR])
            refresh.assert_not_called()

    def test_external_caller_cannot_queue_sales(self):
        with mock.patch.object(host._request_queue, "acquire") as acquire:
            self.assertEqual(send({"requests": [PAIR]}, "192.0.2.10")[0], 403)
            acquire.assert_not_called()

    def test_invalid_pairs_never_enter_queue(self):
        with mock.patch.object(host._request_queue, "acquire") as acquire:
            for selection in (
                [], None, [PAIR, PAIR], [dict(PAIR, storeKey="003769")],
                [dict(PAIR, storeKey="3769-abc")], [dict(PAIR, businessDate="2026-02-30")],
                [dict(PAIR, siteId=55)], [dict(PAIR, storeKey=str(k)) for k in range(1, 32)],
            ):
                self.assertEqual(send({"requests": selection})[0], 400)
            acquire.assert_not_called()

    def test_isolated_low_priority_batch_never_calls_daily_sales(self):
        with (
            mock.patch.object(host, "_run_daily_sales_fetch") as daily,
            mock.patch.object(host, "_run_hourly_sales_fetch", return_value={"hourlyReports": []}) as fetch,
            mock.patch.object(host._request_queue, "acquire", wraps=host._request_queue.acquire) as acquire,
        ):
            self.assertEqual(send({"requests": [PAIR]})[0], 200)
            self.assertEqual(acquire.call_args.kwargs["priority"], 3)
            fetch.assert_called_once_with([PAIR])
            daily.assert_not_called()

    def test_expired_session_refreshes_rusty_only_and_at_most_once(self):
        for second_status in (200, 401):
            with self.subTest(second_status=second_status), tempfile.TemporaryDirectory() as tmp:
                cookies, headers = Path(tmp) / "cookies.json", Path(tmp) / "headers.json"
                cookies.write_text(json.dumps(COOKIES))
                headers.write_text(json.dumps(METADATA))
                with (
                    mock.patch.object(host, "COOKIES_FILE", cookies),
                    mock.patch.object(host, "HEADERS_FILE", headers),
                    mock.patch.object(host, "RUN_SESSION_HELPER", False),
                    mock.patch.object(host, "SALES_REFRESH_ON_401", True),
                    mock.patch.object(host, "_run_session_helper") as refresh,
                    mock.patch.object(requests.Session, "post", side_effect=[
                        response({}, 401), response(DATA, second_status),
                    ]) as post,
                ):
                    code, payload = send({"requests": [PAIR]})
                self.assertEqual(code, 200)
                if second_status == 401:
                    self.assertEqual(payload["hourlyReports"], [])
                    self.assertEqual(payload["hourlyErrors"], [{**PAIR, "reason": "request_failed"}])
                self.assertNotIn("fixture", json.dumps(payload))
                self.assertEqual(post.call_count, 2)
                refresh.assert_called_once_with(org="rusty", cookies_file=cookies, headers_file=headers)


if __name__ == "__main__":
    unittest.main()
