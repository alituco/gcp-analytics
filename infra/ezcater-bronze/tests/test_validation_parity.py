"""Execute old/new generated validation SELECTs against synthetic local data.

Install requirements-tests.txt to run this optional suite. DuckDB is a local
behavioral check, not a substitute for checking Athena's execution and plans.
The frozen SQL oracle predates the scan consolidation. No fixture contains
customer data, AWS credentials, or production event identifiers.
"""
import copy
from datetime import datetime
import importlib.util
import json
from pathlib import Path
import sys
import types
import unittest

try:
    import duckdb
    import sqlglot
    from sqlglot import exp
except ImportError:
    duckdb = sqlglot = exp = None


ROOT = Path(__file__).resolve().parents[1]
CUTOFF = "2026-10-19 12:00:00.000000"
BRAND = "rusty_taco"
SOURCE = "gcp_raw.ezcater_order_details_sanitized_v1"
TARGET = "gcp_bronze.ezcater_order_snapshots_v1"
RAW = "gcp_raw.ezcater_order_details_raw_v1"


def load_handler():
    sys.modules.setdefault("boto3", types.ModuleType("boto3"))
    sys.path.insert(0, str(ROOT))
    spec = importlib.util.spec_from_file_location("parity_ezcater_handler", ROOT / "handler.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def legacy_sql(handler, stage):
    """Frozen deployed statements() transformations for the old SQL template."""
    predicate = (
        f"brand_key = '{BRAND}' AND (captured_at_utc <= TIMESTAMP '{CUTOFF}' "
        "OR captured_at_utc IS NULL)"
    )
    sql = (ROOT / "tests/fixtures/validation_legacy.sql").read_text().replace(
        "gcp_raw.rusty_ezcater_", "gcp_raw.ezcater_"
    )
    for table in (SOURCE, TARGET):
        sql = sql.replace(
            f"SELECT *\n  FROM {table}",
            f"SELECT *\n  FROM {table} WHERE {predicate}",
        )
    for table in ("gcp_raw.ezcater_webhook_raw_v1", "gcp_raw.ezcater_webhook_events_v1"):
        sql = sql.replace(f"FROM {table}\n", f"FROM {table} WHERE brand_key = '{BRAND}'\n")
    captured = (
        "TRY(from_iso8601_timestamp(json_extract_scalar(TRY(json_parse(raw_line)), "
        "'$.captured_at_utc')))"
    )
    sql = sql.replace(
        f"FROM {RAW}\n",
        f"FROM {RAW} WHERE brand_key = '{BRAND}' AND ({captured} <= "
        f"from_iso8601_timestamp('{CUTOFF.replace(' ', 'T')}Z') OR {captured} IS NULL)\n",
    )
    ids = ", ".join(
        f"'{caterer}'" for caterer, brand in handler.CATERER_BRANDS.items() if brand == BRAND
    )
    sql = sql.replace(
        "SELECT\n  (SELECT count(*) FROM webhook_physical)",
        "SELECT\n"
        f"  (SELECT count(*) FROM raw_source WHERE coalesce(caterer_id, '') NOT IN ({ids})) AS unknown_brand_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE captured_at_utc IS NULL) AS invalid_capture_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE coalesce(trim(notification_id), '') = '' OR coalesce(trim(order_id), '') = '' OR coalesce(trim(request_order_id), '') = '') AS empty_id_rows,\n"
        "  (SELECT count(*) FROM raw_source WHERE source_webhook_s3_key IS NULL) AS missing_webhook_paths,\n"
        "  (SELECT count(*) FROM webhook_physical)",
    )
    if stage == "preflight":
        sql = sql.replace(
            f"SELECT *\n  FROM {TARGET} WHERE {predicate}",
            "SELECT *, CAST(NULL AS timestamp) AS ingested_at_utc FROM raw_source",
        )
    return sql


def duckdb_sql(sql):
    """Translate syntax, preserving the few differing Trino built-in semantics."""
    def adapt(node):
        if isinstance(node, exp.CountIf):
            # Trino count_if equals COUNT(CASE WHEN p THEN 1 END), including 0
            # on empty input. DuckDB's count_if yields NULL for empty input.
            return exp.Count(this=exp.Case(ifs=[
                exp.If(this=node.this.copy().transform(adapt), true=exp.Literal.number(1))
            ]))
        if isinstance(node, exp.ArrayDistinct):
            # Trino preserves one NULL, while DuckDB list_distinct drops NULLs.
            return exp.Anonymous(this="trino_array_distinct", expressions=[node.this.copy().transform(adapt)])
        if isinstance(node, exp.TryCast) and node.args["to"].is_type("BIGINT"):
            # DuckDB rounds decimal/exponent strings when casting to BIGINT;
            # Trino's VARCHAR-to-BIGINT conversion requires integer syntax.
            return exp.Anonymous(this="trino_try_bigint", expressions=[node.this.copy().transform(adapt)])
        if isinstance(node, exp.Reduce):
            # DuckDB list_reduce requires a compatible element/accumulator type;
            # Trino permits JSON elements with a BIGINT accumulator. The SQL's
            # zero-initialized additive fold is equivalent to summing its lambda.
            merge = node.args["merge"]
            finish = node.args["finish"]
            if not (
                isinstance(merge.this, exp.Add)
                and merge.this.this == merge.expressions[0]
                and finish.this == finish.expressions[0]
                and node.args["initial"].sql(dialect="trino") in ("CAST('0' AS BIGINT)", "CAST(0 AS BIGINT)")
            ):
                raise AssertionError("Unsupported REDUCE shape in local parity adapter")
            mapped = exp.Anonymous(this="list_transform", expressions=[
                node.this.copy().transform(adapt),
                exp.Lambda(this=merge.this.expression.copy().transform(adapt), expressions=[merge.expressions[1].copy()]),
            ])
            return exp.Coalesce(
                this=exp.Anonymous(this="list_sum", expressions=[mapped]),
                expressions=[exp.Literal.number(0)],
            )
        return node

    return sqlglot.parse_one(sql, read="trino").transform(adapt).sql(dialect="duckdb")


SOURCE_COLUMNS = {
    "brand_key": "VARCHAR", "notification_id": "VARCHAR", "order_id": "VARCHAR",
    "request_order_id": "VARCHAR", "caterer_id": "VARCHAR",
    "webhook_event_key_source": "VARCHAR", "webhook_occurred_at_source": "VARCHAR",
    "source_received_date": "DATE", "source_received_hour": "INTEGER",
    "captured_at_utc": "TIMESTAMP", "webhook_occurred_at_utc": "TIMESTAMP",
    "source_order_details_s3_path": "VARCHAR", "source_webhook_s3_key": "VARCHAR",
    "detail_partition_date": "DATE", "order_items": "INTEGER[]",
    "fees_discounts": "INTEGER[]", "tableware_choices": "INTEGER[]",
    "item_row_count": "BIGINT", "fee_discount_count": "BIGINT",
    "tableware_choice_count": "BIGINT", "currency": "VARCHAR",
}


@unittest.skipUnless(duckdb and sqlglot, "install infra/ezcater-bronze/requirements-tests.txt for SQL parity tests")
class ValidationParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.handler = load_handler()
        cls.caterer = next(k for k, v in cls.handler.CATERER_BRANDS.items() if v == BRAND)
        cls.generated = cls.handler.statements(CUTOFF, BRAND)

    def setUp(self):
        self.db = duckdb.connect(":memory:")
        self.db.execute("SET TimeZone='UTC'")
        self.db.execute("CREATE SCHEMA gcp_raw")
        self.db.execute("CREATE SCHEMA gcp_bronze")
        self.db.execute(
            "CREATE MACRO trino_array_distinct(a) AS CASE WHEN len(a) > list_count(a) "
            "THEN list_append(list_distinct(a), NULL) ELSE list_distinct(a) END"
        )
        self.db.execute(
            "CREATE MACRO trino_try_bigint(v) AS CASE "
            "WHEN regexp_full_match(trim(v), '[+-]?[0-9]+') THEN TRY_CAST(v AS BIGINT) ELSE NULL END"
        )
        self.tables = {
            SOURCE: SOURCE_COLUMNS,
            TARGET: {**SOURCE_COLUMNS, "ingested_at_utc": "TIMESTAMP"},
            RAW: {"brand_key": "VARCHAR", "raw_line": "VARCHAR", "detail_partition_date": "VARCHAR"},
            "gcp_raw.ezcater_webhook_raw_v1": {
                "brand_key": "VARCHAR", "raw_line": "VARCHAR", "webhook_received_date": "VARCHAR",
                "webhook_received_hour": "VARCHAR",
            },
            "gcp_raw.ezcater_webhook_events_v1": {"brand_key": "VARCHAR", "notification_id": "VARCHAR"},
        }
        for table, columns in self.tables.items():
            self.db.execute(f"CREATE TABLE {table} ({', '.join(f'{k} {v}' for k, v in columns.items())})")

    def tearDown(self):
        self.db.close()

    def insert(self, table, *rows):
        if rows:
            columns = self.tables[table]
            self.db.executemany(
                f"INSERT INTO {table} VALUES ({', '.join('?' for _ in columns)})",
                [tuple(row.get(key) for key in columns) for row in rows],
            )

    def row(self, notification="event-a", **overrides):
        row = dict(
            brand_key=BRAND, notification_id=notification, order_id="order-a", request_order_id="order-a",
            caterer_id=self.caterer, webhook_event_key_source="raw_webhook", webhook_occurred_at_source="raw_webhook",
            source_received_date="2026-10-18", source_received_hour=9,
            captured_at_utc=datetime(2026, 10, 18, 10), webhook_occurred_at_utc=datetime(2026, 10, 18, 9),
            source_order_details_s3_path="s3://synthetic/order_details/received_date=2026-10-18/event.json",
            source_webhook_s3_key="synthetic/received_date=2026-10-18/hour=09/event.json",
            detail_partition_date="2026-10-18", order_items=[1], fees_discounts=[], tableware_choices=[],
            item_row_count=1, fee_discount_count=0, tableware_choice_count=0, currency="USD",
            ingested_at_utc=datetime(2026, 10, 18, 11),
        )
        return {**row, **overrides}

    def detail(self, payload=None, **overrides):
        if payload is None:
            payload = {
                "schema_version": "ezcater_order_details_v1", "captured_at_utc": "2026-10-18T10:00:00Z",
                "graphql_response": {"data": {"order": {"totals": {}, "catererCart": {}}}},
            }
        return {
            "brand_key": BRAND, "raw_line": json.dumps(payload), "detail_partition_date": "2026-10-18",
            **overrides,
        }

    def add_valid(self):
        self.insert(SOURCE, self.row())
        self.insert(TARGET, self.row())
        self.insert(RAW, self.detail())
        self.insert("gcp_raw.ezcater_webhook_raw_v1", dict(
            brand_key=BRAND, raw_line='{"id":"event-a"}', webhook_received_date="2026-10-18", webhook_received_hour="09"
        ))
        self.insert("gcp_raw.ezcater_webhook_events_v1", dict(brand_key=BRAND, notification_id="event-a"))

    def execute(self, sql):
        result = self.db.execute(duckdb_sql(sql))
        rows = result.fetchall()
        self.assertEqual(len(rows), 1)
        return dict(zip([column[0] for column in result.description], rows[0]))

    def assert_parity(self):
        results = {}
        for stage in ("preflight", "validate"):
            with self.subTest(stage=stage):
                expected = self.execute(legacy_sql(self.handler, stage))
                actual = self.execute(self.generated[stage])
                self.assertEqual(actual, expected)
                results[stage] = actual
        return results

    def test_empty_sources_preserve_zero_counts_null_arrays_and_maxima(self):
        result = self.assert_parity()["validate"]
        self.assertEqual(result["raw_rows"], 0)
        self.assertEqual(result["duplicate_bronze_event_keys"], 0)
        self.assertEqual(result["invalid_item_money_values"], 0)
        self.assertEqual(result["invalid_fee_money_values"], 0)
        self.assertIsNone(result["currencies"])
        self.assertIsNone(result["latest_capture_at_utc"])

    def test_valid_source_and_bronze_pass_existing_validation_gate(self):
        self.add_valid()
        for result in self.assert_parity().values():
            self.handler.validate_counts(result)

    def test_except_uses_distinct_keys_and_null_keys_compare_equal(self):
        self.insert(SOURCE, self.row(None), self.row("raw-only"), self.row("raw-only"))
        self.insert(TARGET, self.row(None), self.row("bronze-only"), self.row("bronze-only"), self.row("bronze-only"))
        result = self.assert_parity()["validate"]
        self.assertEqual(result["raw_events_missing_from_bronze"], 1)
        self.assertEqual(result["bronze_events_missing_from_raw"], 1)
        self.assertEqual(result["duplicate_bronze_event_keys"], 1)
        self.assertEqual(result["missing_notification_ids"], 1)

    def test_absent_null_key_and_duplicate_null_key_groups(self):
        self.insert(SOURCE, self.row("matched"))
        self.insert(TARGET, self.row("matched"), self.row(None), self.row(None), self.row(None))
        result = self.assert_parity()["validate"]
        self.assertEqual(result["bronze_events_missing_from_raw"], 1)
        self.assertEqual(result["duplicate_bronze_event_keys"], 1)

    def test_null_empty_invalid_identifiers_and_lineage_are_preserved(self):
        nulls = self.row(None, order_id=None, request_order_id=None, caterer_id=None,
                         captured_at_utc=None, webhook_occurred_at_utc=None, source_received_date=None,
                         source_received_hour=None, source_order_details_s3_path=None, source_webhook_s3_key=None,
                         webhook_event_key_source=None, webhook_occurred_at_source=None,
                         order_items=None, fees_discounts=None, tableware_choices=None, currency=None)
        invalid = self.row(" ", order_id="", request_order_id="different", caterer_id="unknown",
                           webhook_event_key_source="envelope_fallback", webhook_occurred_at_source="envelope_fallback",
                           source_order_details_s3_path="bad", source_webhook_s3_key="bad", order_items=[1, 2],
                           fees_discounts=[1], tableware_choices=[1])
        self.insert(SOURCE, nulls, invalid)
        self.insert(TARGET, nulls, invalid)
        result = self.assert_parity()["validate"]
        self.assertEqual(result["unknown_brand_rows"], 2)
        self.assertEqual(result["invalid_capture_rows"], 1)
        self.assertEqual(result["empty_id_rows"], 2)
        self.assertEqual(result["event_keys_without_raw_lineage"], 1)
        self.assertEqual(result["source_date_path_mismatches"], 1)
        self.assertEqual(result["item_count_mismatches"], 1)
        self.assertEqual(result["currencies"], ["USD", None])

    def test_malformed_json_schema_and_order_item_fee_money(self):
        self.insert("gcp_raw.ezcater_webhook_raw_v1", *[
            dict(brand_key=BRAND, raw_line=line, webhook_received_date="2026-10-18", webhook_received_hour="09")
            for line in ("{invalid", "null", "{}", '{"id":null}', '{"id":""}', '{"id":"ok"}')
        ])
        payload = json.loads(self.detail()["raw_line"])
        order = payload["graphql_response"]["data"]["order"]
        order["totals"] = {
            "subTotal": {"subunitsV2": "oops"}, "salesTax": {"subunitsV2": "no"},
            "tip": {"subunitsV2": "10"}, "salesTaxRemittance": {"subunitsV2": None},
        }
        order["catererCart"] = {
            "orderItems": [None, {}, {"totalInSubunits": {"subunitsV2": "oops"}},
                           {"totalInSubunits": {"subunitsV2": "9223372036854775808"}},
                           {"totalInSubunits": {"subunitsV2": "12"}}],
            "feesAndDiscounts": [None, {"cost": {"subunitsV2": "bad"}}, {"cost": {"subunitsV2": None}}],
        }
        wrong_arrays = copy.deepcopy(payload)
        wrong_arrays["graphql_response"]["data"]["order"]["catererCart"] = {
            "orderItems": {"not": "an array"}, "feesAndDiscounts": "not an array"
        }
        self.insert(RAW, self.detail(payload), self.detail(wrong_arrays), self.detail({}),
                    self.detail(raw_line="{invalid"), self.detail(raw_line="null"))
        result = self.assert_parity()["validate"]
        self.assertEqual(result["invalid_order_money_rows"], 2)
        self.assertEqual(result["invalid_item_money_values"], 2)
        self.assertEqual(result["invalid_fee_money_values"], 1)
        self.assertEqual(result["malformed_json_rows"], 1)
        self.assertEqual(result["unsupported_schema_rows"], 2)
        self.assertEqual(result["malformed_webhook_json_rows"], 1)
        self.assertEqual(result["webhook_rows_missing_notification_id"], 3)

    def test_brand_and_cutoff_filters_include_null_captures_and_historical_arrivals(self):
        before = self.row("historical", source_received_date="2026-09-01", detail_partition_date="2026-10-18",
                          webhook_occurred_at_utc=datetime(2026, 9, 1),
                          source_webhook_s3_key="synthetic/received_date=2026-09-01/hour=09/event.json")
        future = self.row("future", captured_at_utc=datetime(2026, 10, 20))
        other = self.row("other", brand_key="dunn_brothers")
        unknown_time = self.row("null-capture", captured_at_utc=None)
        boundary = self.row("at-cutoff", captured_at_utc=datetime(2026, 10, 19, 12))
        self.insert(SOURCE, before, future, other, unknown_time, boundary)
        self.insert(TARGET, before, future, other, unknown_time, boundary)
        future_payload = json.loads(self.detail()["raw_line"])
        future_payload["captured_at_utc"] = "2026-10-20T00:00:00Z"
        self.insert(RAW, self.detail(), self.detail(future_payload), self.detail(brand_key="dunn_brothers"),
                    self.detail({"schema_version": "ezcater_order_details_v1"}))
        result = self.assert_parity()["validate"]
        self.assertEqual(result["raw_rows"], 3)
        self.assertEqual(result["physical_raw_rows"], 2)
        self.assertEqual(result["invalid_capture_rows"], 1)
        self.assertEqual(result["source_date_path_mismatches"], 0)

    def test_every_order_money_field_and_integer_syntax_is_checked(self):
        money_fields = (
            "subTotal", "salesTax", "salesTaxRemittance", "tip",
            "pointOfSaleIntegrationFee", "customerTotalDue",
        )
        for field in money_fields:
            payload = json.loads(self.detail()["raw_line"])
            order = payload["graphql_response"]["data"]["order"]
            order["totals"] = {name: {"subunitsV2": "10"} for name in money_fields}
            order["totals"][field]["subunitsV2"] = "1.5"
            order["catererCart"] = {
                "orderItems": [{"totalInSubunits": {"subunitsV2": "1e2"}}],
                "feesAndDiscounts": [{"cost": {"subunitsV2": "1.5"}}],
            }
            self.insert(RAW, self.detail(payload))
        result = self.assert_parity()["validate"]
        self.assertEqual(result["invalid_order_money_rows"], len(money_fields))
        self.assertEqual(result["invalid_item_money_values"], len(money_fields))
        self.assertEqual(result["invalid_fee_money_values"], len(money_fields))


if __name__ == "__main__":
    unittest.main()
