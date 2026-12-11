import sys
import unittest
from datetime import date, timedelta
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

    def test_hourly_uses_native_store_clock_preserves_refunds_disagreements_and_extended_hours(self):
        self.dashboard.update({"busiDate":"10/19/2026", "ssPK":"402", "hrlDetailArray":[
            {"index":13, "sales":-101, "transCount":0},
            {"index":2, "sales":200, "transCount":1},
            {"index":26, "sales":0, "transCount":0},
        ]})
        report=scrape(self.client,[STORE],DAY,1,["356"])
        self.assertEqual(report["hourlyErrors"], [])
        self.assertEqual(report["stores"][0]["trans_count"],"2")
        self.assertEqual(report["hourlyReports"],[{
            "storeKey":"356","businessDate":"2026-10-19","siteId":402,"hours":[
                {"hour":2,"netCents":200,"checks":1},
                {"hour":13,"netCents":-101,"checks":0},
                {"hour":26,"netCents":0,"checks":0},
            ],
        }])
        self.assertNotIn("hourlyReports",scrape(self.client,[STORE],DAY,1))
        self.assertEqual(scrape(self.client,[STORE],DAY,1,["999"])["hourlyReports"],[])

    def test_native_hourly_does_not_require_a_daily_cash_record(self):
        self.weekly = []
        self.dashboard.update({"busiDate":"10/19/2026","hrlDetailArray":[{"index":11,"sales":321,"transCount":1}]})
        payload=scrape(self.client,[STORE],DAY,1,[356])
        self.assertEqual(payload["stores"],[])
        self.assertEqual(payload["hourlyReports"][0]["hours"],[{"hour":11,"netCents":321,"checks":1}])

    def test_unavailable_or_wrong_source_hourly_is_never_invented(self):
        row={"index":11,"sales":321,"transCount":1}
        for change in (
            {"ssPK":77},{"busiDate":"10/18/2026"},{"hrlDetailArray":[dict(row,eoSiteMainPK=88)]},
            {"hrlDetailArray":[dict(row,busiDate="10/18/2026")]},{"hrlDetailArray":[dict(row,transCount=None)]},
            {"hrlDetailArray":[dict(row,sales=1.25)]},{"hrlDetailArray":[row,row]},
            {"hrlDetailArray":[]},
        ):
            with self.subTest(change=change):
                self.dashboard={"busiDate":"10/19/2026","hrlDetailArray":[row],**change}
                payload=scrape(self.client,[STORE],DAY,1,[356])
                self.assertEqual(payload["hourlyReports"],[])
                self.assertEqual(len(payload["stores"]),1)
                if self.dashboard["hrlDetailArray"]:
                    self.assertEqual(len(payload["hourlyErrors"]),1)

    def test_weekly_report_retains_revenue_center_cents_and_checks(self):
        self.weekly[0]["eoCshRevCenterDetailArray"] = [
            {"eoCustRevCenter_textDesc": "Dine In", "netSales": 70, "transCount": 1},
            {"eoCustRevCenter_textDesc": "Call In", "netSales": 29, "transCount": 1},
        ]
        payload = scrape(self.client, [STORE], DAY, 1)
        self.assertEqual(payload["stores"][0]["revenueCenters"], [
            {"name": "Dine In", "netCents": 70, "checks": 1},
            {"name": "Call In", "netCents": 29, "checks": 1},
        ])

    def test_weekly_retry_fills_omitted_sunday_before_dashboard(self):
        sunday = DAY - timedelta(days=1)
        report = {"busiDate": "10/18/2026", "cshMain": MONEY,
                  "eoCshRevCenterDetailArray": [
                      {"eoCustRevCenter_textDesc": "Dine In", "netSales": 99, "transCount": 2},
                  ]}
        respond = self.client.http.post

        def weekly_by_date(url, *, json, **kwargs):
            self.weekly = [report] if json["objectHash"].get("busiDate") == "10/18/2026" else []
            return respond(url, json=json, **kwargs)

        self.client.http.post = weekly_by_date
        payload = scrape(self.client, [STORE], sunday, 1)
        self.assertEqual(payload["stores"][0]["action_used"], WEEKLY)
        self.assertEqual(payload["stores"][0]["revenueCenters"][0]["netCents"], 99)
        self.assertFalse(any(url.endswith(DASHBOARD) for url, _ in self.requests))

    def test_weekly_retry_only_enriches_an_existing_cash_rollup_if_totals_agree(self):
        for direct_sales, expected_centers in [(99, True), (350, False)]:
            with self.subTest(direct_sales=direct_sales):
                tuesday = DAY + timedelta(days=1)
                respond = self.respond

                def weekly_by_date(url, *, json, **kwargs):
                    direct = json["objectHash"].get("busiDate") == "10/20/2026"
                    self.weekly = [{"busiDate": "10/20/2026", "cshMain": {
                        **MONEY, "sales": direct_sales if direct else 99,
                    }, **({"eoCshRevCenterDetailArray": [
                        {"eoCustRevCenter_textDesc": "Dine In", "netSales": direct_sales, "transCount": 2},
                    ]} if direct else {})}]
                    return respond(url, json=json, **kwargs)

                self.client.http.post = weekly_by_date
                payload = scrape(self.client, [STORE], tuesday, 1)
                self.assertEqual(payload["stores"][0]["net_sales"], "0.99")
                self.assertEqual("revenueCenters" in payload["stores"][0], expected_centers)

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


class LiveRosterTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock(host="pmooyahu1.plumpos.com", base="https://fixture.invalid/")
        self.client.identity.return_value = {
            "eoFranchiseUserArray": [
                {"eoFranchisePK": 4, "primaryKey": 40, "isActive": True},
                {"eoFranchisePK": 5, "primaryKey": 50, "isActive": True},
            ]
        }
        self.rosters = {
            4: [self.site(500, "099", "MOOYAH #99"), self.site(501, "77", "MOOYAH Lab")],
            5: [
                self.site(500, "099", "MOOYAH #99"),
                self.site(502, "New 99", "MOOYAH Valley", 5),
                self.site(503, "386", "MOOYAH New Restaurant", 5),
            ],
        }
        self.client.dashboard_roster.side_effect = lambda group, user: (
            {"frnchGrpPk": group},
            {"sitesForCustApp": self.rosters[group]},
        )
        self.values = {500: 1009, 502: 0, 503: 0}
        self.reads = []
        self.client.request.side_effect = self.report

    @staticmethod
    def site(pk, code, title, group=4):
        return {
            "primaryKey": pk,
            "id": code,
            "title": title,
            "franchisePK": group,
            "city": "Valley",
            "state": "TX",
            "zipCode": "75000",
            "addressLine1": "123 Road St",
            "isDummySite": False,
        }

    def report(self, action, selected, obj):
        site_id = selected["ssPK"]
        self.reads.append((site_id, selected["frnchGrpPk"], action))
        value = self.values.get(site_id)
        if action == DASHBOARD:
            return {"dayDetailArray": []}
        if value is None:
            return []
        return [
            {
                "busiDate": DAY.isoformat(),
                "cshMain": {"sales": value, "grossSales": value, "tax": 0, "transCount": int(value > 0)},
            }
        ]

    def test_uses_live_roster_deduplicating_memberships_and_consolidating_aliases(self):
        self.client.identity.return_value["eoFranchiseGrpArray"] = [
            {"primaryKey": 4, "franchiseName": "North"},
            {"primaryKey": 5, "franchiseName": "South"},
        ]
        payload = scrape(self.client, None, DAY, 1)
        self.assertEqual(payload["failedStores"], [])
        self.assertEqual(payload["expectedStoreKeys"], ["99", "386"])
        self.assertEqual(
            payload["discoveredStores"][0],
            {"storeKey": "99", "storeName": "MOOYAH #99", "siteIds": [500, 502], "franchiseIds": [4, 5],
             "franchisees": [{"id": 4, "name": "North"}, {"id": 5, "name": "South"}]},
        )
        self.assertEqual(
            [(r["store_id"], r["net_sales"]) for r in payload["stores"]],
            [("99", "10.09"), ("386", "0.00")],
        )
        self.assertEqual(self.reads, [(500, 4, WEEKLY), (502, 5, WEEKLY), (503, 5, WEEKLY)])
        self.rosters[5].pop()
        self.assertEqual(scrape(self.client, None, DAY, 1)["expectedStoreKeys"], ["99"])

    def test_duplicate_agreement_keeps_one_and_incomplete_or_conflicting_alias_is_visible(self):
        for value, expect_row in [(1009, True), (100, False), (None, False)]:
            with self.subTest(value=value):
                self.values[502] = value
                payload = scrape(self.client, None, DAY, 1)
                matched = [r for r in payload["stores"] if r["store_id"] == "99"]
                self.assertEqual(len(matched), int(expect_row))
                self.assertEqual(
                    [x["storeKey"] for x in payload["failedStores"]], [] if expect_row else ["99"]
                )

    def test_unsupported_identifiers_locations_and_unavailable_groups_are_audited(self):
        self.client.identity.return_value["eoFranchiseGrpArray"] = [{"primaryKey": 6}]
        self.rosters[4].append(self.site(504, "not numbered", "MOOYAH Valley East"))
        self.rosters[5][1]["addressLine1"] = "Different St"
        payload = scrape(self.client, None, DAY, 1)
        self.assertEqual(
            {f["storeKey"] for f in payload["failedStores"]}, {"franchise:6", "site:504", "99"}
        )
        self.assertEqual([r["store_id"] for r in payload["stores"]], ["386"])

    def test_cross_listed_site_read_through_franchise_that_lists_it_when_owner_does_not(self):
        self.rosters[4] = []
        payload = scrape(self.client, None, DAY, 1)
        self.assertEqual([r for r in self.reads if r[0] == 500], [(500, 5, WEEKLY)])
        self.assertEqual([r["store_id"] for r in payload["stores"]], ["99", "386"])
        self.assertEqual(payload["failedStores"], [])
        self.assertEqual(self.client.dashboard_roster.call_args_list[-1].args, (5, 50))

    def test_revoked_cross_listing_cannot_fetch_or_fabricate_sales(self):
        self.rosters[4] = []
        rosters = [self.rosters[4], self.rosters[5], []]
        self.client.dashboard_roster.side_effect = lambda group, user: (
            {"frnchGrpPk": group},
            {"sitesForCustApp": rosters.pop(0)},
        )
        payload = scrape(self.client, None, DAY, 1)
        self.assertFalse(any(site_id == 500 for site_id, _, _ in self.reads))
        failed = [f for f in payload["failedStores"] if f["storeKey"] == "99"]
        self.assertIn("no longer confirmed", failed[0]["reason"])
        self.assertEqual([r["store_id"] for r in payload["stores"]], ["386"])

    def test_denied_owner_report_retries_only_through_an_entitled_cross_listing(self):
        def fetch(action, selected, obj):
            if selected["ssPK"] == 500 and selected["frnchGrpPk"] == 4:
                raise ValueError("Forbidden for this franchise")
            return self.report(action, selected, obj)

        self.client.request.side_effect = fetch
        payload = scrape(self.client, None, DAY, 1)
        self.assertEqual([r for r in self.reads if r[0] == 500], [(500, 5, WEEKLY)])
        self.assertEqual(payload["failedStores"], [])
        self.rosters[5] = []
        denied = scrape(self.client, None, DAY, 1)
        self.assertIn("Forbidden", denied["failedStores"][0]["reason"])
        self.assertEqual(denied["stores"], [])

    def test_riverton_replacement_code_uses_explicit_restaurant_number(self):
        old = self.site(552, "362", "MOOYAH #362 Riverton")
        new = self.site(522, "New 3620", "MOOYAH Riverton Utah #362", 5)
        old.update(city="Riverton", state="UT", zipCode="84096", addressLine1="S Partridge Hill Ln")
        new.update(city="Riverton", state="UT", zipCode="84096", addressLine1="4578 W Partridge Hill Ln")
        self.rosters.update({4: [old], 5: [new]})
        self.values.update({552: 0, 522: 9042})
        payload = scrape(self.client, None, DAY, 1)
        self.assertEqual(payload["expectedStoreKeys"], ["362"])
        self.assertEqual(payload["discoveredStores"][0]["siteIds"], [522, 552])
        self.assertEqual(payload["stores"][0]["ssPK"], "522")
        self.assertEqual(payload["failedStores"], [])
