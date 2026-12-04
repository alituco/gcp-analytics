import sys
import unittest
from datetime import date
from json import dumps
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from fetch_mooyah_daily_sales import (
    DASHBOARD,
    WEEKLY,
    MooyahClient,
    SessionExpired,
    scrape,
)

STORE = {"store_key": "356", "store_code": "0356", "site_id": 402, "franchise_id": 12}
DAY = date(2026, 10, 19)
CONTEXT = {"scPK": 1, "scuPK": 2, "sauPK": 3, "sccPK": 4}
MONEY = {"sales": 99, "netSales": 1000, "grossSales": 122, "taxes": -1, "transCount": 2}


class MooyahSalesTests(unittest.TestCase):
    def setUp(self):
        self.client = MooyahClient(
            {"host": "pmooyahu1.plumpos.com", "app_root": "mooyah01", "selected_object_hash": CONTEXT},
            {"JSESSIONID": "fixture"},
        )
        self.addCleanup(self.client.http.close)
        self.site = {"id": "0356", "primaryKey": 402, "franchisePK": 12, "isDummySite": False}
        self.extra = {
            "isAuthenticated": True,
            "hubSchemaID": "prod_plm_mooyah2",
            "ssPK": 8,
            "eoFranchiseUserArray": [{"eoFranchisePK": 12, "primaryKey": 9, "isActive": True}],
            "custApps": [
                {
                    "eoAppMain": {"primaryKey": 17},
                    "primaryKey": 88,
                    "isAccessAllow": True,
                    "isActive": True,
                }
            ],
        }
        self.weekly = [{"busiDate": "10/19/2026", "cshMain": MONEY}]
        self.dashboard = {"dayDetailArray": []}
        self.requests = []
        self.client.http.post = self.respond

    def respond(self, url, *, json: dict, **kwargs):
        self.requests.append((url, json))
        self.assertFalse(kwargs["allow_redirects"])
        route = url.split("/")[-1]
        scope = json["selectedObjectHash"]
        if route == "RIBLoginBean.userResp":
            data = {"extraParams": self.extra}
        elif route == "RIBLoginBean.redirectPage":
            self.assertEqual((scope["frnchGrpPk"], scope["frnchUserPk"]), (12, 9))
            data = {}
        elif route == "EOCustUser.storeListForCustApps":
            self.assertEqual(json["objectHash"], {"custAppPKs": [88]})
            data = {"17": {"custAppPK": 88, "eoAppMainPK": 17, "sitesForCustApp": [self.site]}}
        else:
            self.assertEqual(
                (
                    scope["frnchGrpPk"],
                    scope["frnchUserPk"],
                    scope["ssPK"],
                    scope["saPK"],
                    scope["scaPK"],
                ),
                (12, 9, 402, 17, 88),
            )
            data = self.weekly if route == WEEKLY else self.dashboard
        response = Mock(status_code=200, is_redirect=False)
        response.json.return_value = {"responseResult": dumps({"result": {"data": data}})}
        return response

    def test_weekly_and_dashboard_return_only_explicit_store_days(self):
        self.dashboard["dayDetailArray"] = [{"busiDate": "10/18/2026", **MONEY}]
        payload = scrape(self.client, [STORE], DAY, 2)
        self.assertEqual(payload["failedStores"], [])
        self.assertEqual(payload["expectedStoreKeys"], ["356"])
        rows = {r["busiDate"]: r for r in payload["stores"]}
        self.assertEqual(set(rows), {"2026-10-19", "2026-10-18"})
        self.assertEqual(rows["2026-10-18"]["action_used"], DASHBOARD)
        self.assertEqual(rows["2026-10-19"]["action_used"], WEEKLY)
        for r in rows.values():
            self.assertEqual(
                (r["net_sales"], r["gross_sales"], r["tax"], r["trans_count"]),
                ("0.99", "1.22", "-0.01", "2"),
            )
            self.assertEqual((r["store_id"], r["ssPK"], r["org"]), ("356", "402", "mooyah"))

    def test_denied_scope_and_lab_never_make_sales_requests(self):
        for override in ({"primaryKey": 3}, {"id": "356"}, {"isDummySite": True}, {"franchisePK": 999}):
            with self.subTest(override=override):
                self.requests.clear()
                original = self.site.copy()
                self.site.update(override)
                payload = scrape(self.client, [STORE], DAY, 1)
                self.assertEqual(payload["stores"], [])
                self.assertEqual(payload["failedStores"][0]["storeKey"], "356")
                self.assertFalse(any(url.endswith((WEEKLY, DASHBOARD)) for url, _ in self.requests))
                self.site = original

    def test_wrong_site_date_incomplete_or_invalid_money_does_not_become_zero(self):
        for override in (
            {"ssPK": 999},
            {"busiDate": "10/18/2026"},
            {"grossSales": None},
            {"sales": "NaN"},
            {"transCount": "1.5"},
        ):
            with self.subTest(override=override):
                self.weekly[0]["cshMain"] = {**MONEY, **override}
                payload = scrape(self.client, [STORE], DAY, 1)
                self.assertEqual(payload["stores"], [])
                self.assertIn("2026-10-19", payload["failedStores"][0]["reason"])

    def test_explicit_zero_sales_remain_valid(self):
        self.weekly[0]["cshMain"] = {k: 0 for k in MONEY}
        payload = scrape(self.client, [STORE], DAY, 1)
        self.assertEqual(payload["failedStores"], [])
        self.assertEqual(payload["stores"][0]["net_sales"], "0.00")

    def test_expired_or_wrong_tenant_fails_before_any_report_request(self):
        self.extra["isAuthenticated"] = False
        with self.assertRaises(SessionExpired):
            scrape(self.client, [STORE], DAY, 1)
        self.extra.update(isAuthenticated=True, hubSchemaID="another-tenant")
        with self.assertRaisesRegex(ValueError, "different Plum tenant"):
            scrape(self.client, [STORE], DAY, 1)
        with self.assertRaisesRegex(ValueError, "Expected a Mooyah"):
            MooyahClient({"host": "gcpu2.plumpos.com", "app_root": "hwot007"}, {})
