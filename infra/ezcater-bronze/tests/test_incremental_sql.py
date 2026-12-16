"""Physical partition contracts and end-to-end local replay of the five stages."""
from datetime import date
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_validation_parity import BRAND, CUTOFF, duckdb, duckdb_sql, load_handler, sqlglot

handler = load_handler()
from incremental_sql import DETAILS, EVENTS, SHARED, SOURCE, TARGET, WEBHOOK, scoped_source, scoped_statements


DAYS = ["2026-09-02", "2026-10-18"]


class ScopeTests(unittest.TestCase):
    def test_partition_filters_reach_every_physical_scan(self):
        for brand in handler.BRANDS:
            base = handler.statements(CUTOFF, brand)
            for stage, query in scoped_statements(base, brand, DAYS).items():
                with self.subTest(brand=brand, stage=stage):
                    self.assertNotIn(EVENTS, query)
                    self.assertNotIn(SOURCE, query)
                    self.assertIn(DETAILS, query)
                    self.assertIn(CUTOFF.replace(" ", "T") if stage == "preflight" else CUTOFF, query)
                    if stage != "customer_validate":
                        self.assertIn(WEBHOOK, query)
                    for table, date_column in ((WEBHOOK, "webhook_received_date"), (DETAILS, "detail_partition_date")):
                        predicate = f"FROM {table} WHERE brand_key = '{brand}' AND {date_column} IN ('2026-09-02', '2026-10-18')"
                        self.assertEqual(query.count(table), query.count(predicate))
                    if sqlglot:
                        self.assertEqual(len(sqlglot.parse(query, read="trino")), 1)
            self.assertEqual(base, handler.statements(CUTOFF, brand))
            self.assertIn(SOURCE, scoped_source(brand, DAYS, inline=False))

    def test_reject_bad_scope_and_template_drift(self):
        for days in ([], ["2026-02-29"], ["20260902"], ["2026-10-18') OR true --"], [None]):
            with self.subTest(days=days), self.assertRaises(ValueError):
                scoped_source(BRAND, days)
        with self.assertRaises(ValueError):
            scoped_source("unchecked", DAYS)
        base = handler.statements(CUTOFF, BRAND)
        with self.assertRaises(ValueError):
            scoped_statements(base, "mooyah", DAYS)
        base["customer_validate"] = base["customer_validate"].replace(DETAILS, "other_table")
        with self.assertRaises(ValueError):
            scoped_statements(base, BRAND, DAYS)


@unittest.skipUnless(duckdb and sqlglot, "install requirements-tests.txt for SQL execution")
class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.base = handler.statements(CUTOFF, BRAND)
        self.db = duckdb.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.execute("SET TimeZone='UTC'")
        self.db.execute("CREATE SCHEMA gcp_raw")
        self.db.execute("CREATE SCHEMA gcp_bronze")
        self.db.execute("CREATE MACRO trino_array_distinct(a) AS list_distinct(a)")
        self.db.execute("CREATE MACRO trino_try_bigint(v) AS TRY_CAST(v AS BIGINT)")
        self.db.execute(f'CREATE TABLE {DETAILS} (brand_key VARCHAR, raw_line VARCHAR, '
                        'detail_partition_date VARCHAR, "$path" VARCHAR)')
        self.db.execute(f'CREATE TABLE {WEBHOOK} (brand_key VARCHAR, raw_line VARCHAR, '
                        'webhook_received_date VARCHAR, webhook_received_hour VARCHAR, "$path" VARCHAR)')
        for path in sorted(SHARED.glob("00[34]*.sql")):
            self.db.execute(duckdb_sql(path.read_text()))
        # Empty, typed target from the *original* full-history source.
        projection = self.base["merge"].split("\nUSING (\n")[1].split("\n) AS source\nON target.")[0]
        self.db.execute(f"CREATE TABLE {TARGET} AS " + duckdb_sql(projection) + " LIMIT 0")

    def event(self, day, notification, *, brand=BRAND, event_day=None, captured="2026-10-18T09:00:15Z"):
        prefix = f"raw/landing/ezcater/{brand}"
        key = f"{prefix}/received_date={event_day or day}/hour=09/{notification}.json"
        detail = f"s3://gcp-lake-dev/{prefix}/order_details/received_date={day}/{notification}.json"
        caterer = next(k for k, v in handler.CATERER_BRANDS.items() if v == brand)
        webhook = dict(id=notification, entity_id="order", key="order.created", occurred_at="2026-10-18T09:00:00Z")
        order = {"uuid": "order", "caterer": {"uuid": caterer},
                 "totals": {"customerTotalDue": {"currency": "USD", "subunitsV2": "1520"}}}
        payload = dict(schema_version="ezcater_order_details_v1", captured_at_utc=captured,
                       request=dict(order_id="order"), source=dict(notification_id=notification, source_s3_key=key),
                       graphql_response={"data": {"order": order}})
        self.db.execute(f"INSERT INTO {DETAILS} VALUES(?,?,?,?)", [brand, json.dumps(payload), day, detail])
        self.db.execute(f"INSERT INTO {WEBHOOK} VALUES(?,?,?,?,?)",
                        [brand, json.dumps(webhook), event_day or day, "09", "s3://gcp-lake-dev/" + key])

    def execute(self, query):
        result = self.db.execute(duckdb_sql(query))
        row, = result.fetchall()
        return dict(zip([c[0] for c in result.description], row))

    def test_late_receipt_cutoff_brand_isolation_and_idempotent_merge(self):
        self.event("2026-09-02", "late")
        self.event("2026-10-17", "unselected")
        self.event("2026-10-18", "on-time")
        self.event("2026-10-18", "other-brand", brand="mooyah")
        self.event("2026-10-18", "future", captured="2026-10-19T12:00:01Z")
        query = scoped_statements(self.base, BRAND, DAYS)
        reference = scoped_statements(self.base, BRAND, DAYS, inline=False)
        handler.validate_counts(self.execute(query["preflight"]))
        self.assertEqual(self.execute(query["pending"]), {"pending_rows": 2, "other_date_duplicates": 0})
        self.execute(query["merge"])
        self.execute(query["merge"])
        self.assertEqual(self.execute(query["pending"])["pending_rows"], 0)
        for stage in ("preflight", "pending", "validate", "customer_validate"):
            self.assertEqual(self.execute(query[stage]), self.execute(reference[stage]))
        handler.validate_counts(self.execute(query["validate"]))
        self.assertFalse(any(self.execute(query["customer_validate"]).values()))
        self.assertEqual(self.db.execute(f"SELECT notification_id, customer_total_due_cents FROM {TARGET} "
                                         "ORDER BY notification_id").fetchall(), [("late", 1520), ("on-time", 1520)])

    def test_duplicate_across_dates_is_reported_before_merge_and_cannot_overwrite(self):
        self.event(DAYS[0], "same")
        self.execute(scoped_statements(self.base, BRAND, DAYS[:1])["merge"])
        self.event(DAYS[1], "same")
        self.event(DAYS[1], "new")
        query = scoped_statements(self.base, BRAND, DAYS[1:])
        self.assertEqual(self.execute(query["pending"]), {"pending_rows": 1, "other_date_duplicates": 1})
        self.execute(query["merge"])
        stored = self.db.execute(f"SELECT detail_partition_date FROM {TARGET} WHERE notification_id='same'")
        self.assertEqual(stored.fetchall(), [(date.fromisoformat(DAYS[0]),)])
        with self.assertRaises(ValueError):
            handler.validate_counts(self.execute(self.base["preflight"]))

    def test_out_of_scope_lineage_fails_before_merge_but_full_scan_recovers(self):
        self.event(DAYS[1], "needs-history", event_day=DAYS[0])
        query = scoped_statements(self.base, BRAND, DAYS[1:])
        with self.assertRaises(ValueError):
            handler.validate_counts(self.execute(query["preflight"]))
        handler.validate_counts(self.execute(self.base["preflight"]))


if __name__ == "__main__":
    unittest.main()
