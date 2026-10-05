"""Versioned Shopify API bronze schemas and bounded Athena statement builders."""

DATABASE = "gcp_bronze"
BASE = "s3://gcp-lake-dev/bronze/shopify/api/"
ORDERS = "shopify_api_order_snapshots_v1"
ITEMS = "shopify_api_order_item_snapshots_v1"
BATCHES = "shopify_api_published_batches_v1"

COMMON = [
    ("brand_id", "string"), ("shop_domain", "string"), ("source_system", "string"),
    ("source_batch_id", "string"), ("source_manifest_key", "string"),
    ("source_object_key", "string"), ("schema_version", "int"),
    ("captured_at", "timestamp"), ("ingested_at", "timestamp"),
    ("order_id", "string"), ("order_snapshot_id", "string"),
]
ORDER_MONEY = {
    "original_total": "totalPriceSet", "current_total": "currentTotalPriceSet",
    "original_subtotal": "subtotalPriceSet", "current_subtotal": "currentSubtotalPriceSet",
    "original_discount": "totalDiscountsSet", "current_discount": "currentTotalDiscountsSet",
    "original_tax": "totalTaxSet", "current_tax": "currentTotalTaxSet",
    "shipping_amount": "totalShippingPriceSet", "refunded_amount": "totalRefundedSet",
}
ITEM_MONEY = {
    "original_unit_price": "originalUnitPriceSet", "discounted_unit_price": "discountedUnitPriceSet",
    "original_line_total": "originalTotalSet", "discounted_line_total": "discountedTotalSet",
}
SCHEMAS = {
    ORDERS: COMMON + [
        ("order_name", "string"), ("created_at", "timestamp"), ("updated_at", "timestamp"),
        ("processed_at", "timestamp"), ("cancelled_at", "timestamp"), ("cancel_reason", "string"),
        ("financial_status", "string"), ("fulfillment_status", "string"),
        ("is_test", "boolean"), ("taxes_included", "boolean"),
        ("currency", "string"), ("presentment_currency", "string"),
    ] + [(key, "decimal(20,4)") for key in ORDER_MONEY]
      + [("source_name", "string"), ("sales_channel", "string")],
    ITEMS: COMMON + [
        ("line_item_id", "string"), ("product_id", "string"), ("variant_id", "string"),
        ("name", "string"), ("title", "string"), ("sku", "string"),
        ("product_title", "string"), ("variant_title", "string"), ("variant_sku", "string"),
        ("quantity", "bigint"), ("current_quantity", "bigint"), ("currency", "string"),
    ] + [(key, "decimal(20,4)") for key in ITEM_MONEY],
    BATCHES: [
        ("brand_id", "string"), ("shop_domain", "string"), ("source_system", "string"),
        ("source_batch_id", "string"), ("source_manifest_key", "string"),
        ("source_manifest_hash", "string"), ("source_mode", "string"),
        ("source_window_start", "timestamp"), ("source_window_end", "timestamp"),
        ("source_date_basis", "string"), ("order_count", "bigint"), ("line_item_count", "bigint"),
        ("orders_iceberg_snapshot_id", "bigint"), ("items_iceberg_snapshot_id", "bigint"),
        ("published_at", "timestamp"), ("transform_version", "string"),
    ],
}
FULFILLMENT_ORDER_COLUMNS = [("fulfillment_history_version", "int"),
                             ("fulfillment_captured_at", "timestamp"),
                             ("fulfillment_history_json", "string")]
TABLE_SCHEMAS = {**SCHEMAS, ORDERS: SCHEMAS[ORDERS] + FULFILLMENT_ORDER_COLUMNS}
FINANCIAL_ORDER_COLUMNS = [("financial_history_version", "int"),
                           ("financial_order_updated_at", "timestamp"),
                           ("financial_captured_at", "timestamp"),
                           ("financial_history_json", "string")]
FINANCIAL_TABLE_SCHEMAS = {**TABLE_SCHEMAS, ORDERS: TABLE_SCHEMAS[ORDERS] + FINANCIAL_ORDER_COLUMNS}


def schema_for(table, include_fulfillments=None, include_financials=None):
    if include_fulfillments is None:
        from fulfillments import enabled
        include_fulfillments = enabled()
    if include_financials is None:
        from financial_snapshots import enabled
        include_financials = enabled()
    columns = list(SCHEMAS[table])
    if table == ORDERS:
        if include_fulfillments:
            columns += FULFILLMENT_ORDER_COLUMNS
        if include_financials:
            columns += FINANCIAL_ORDER_COLUMNS
    return columns


KEYS = {ORDERS: ["shop_domain", "order_snapshot_id"],
        ITEMS: ["shop_domain", "order_snapshot_id", "line_item_id"],
        BATCHES: ["shop_domain", "source_batch_id"]}
LOCATIONS = {table: BASE + table.removeprefix("shopify_api_") + "/" for table in SCHEMAS}


def quoted(value):
    return "'" + str(value).replace("'", "''") + "'"


def literal(value, datatype):
    kind = "varchar" if datatype == "string" else datatype
    if value is None:
        return f"CAST(NULL AS {kind})"
    return f"CAST({quoted(str(value).lower() if isinstance(value, bool) else value)} AS {kind})"


def create_sql(table):
    columns = ",\n  ".join(f"{name} {kind}" for name, kind in SCHEMAS[table])
    partition = "" if table == BATCHES else "\nPARTITIONED BY (brand_id, shop_domain, month(ingested_at))"
    return (f"CREATE TABLE {DATABASE}.{table} (\n  {columns}\n){partition}\n"
            f"LOCATION '{LOCATIONS[table]}'\n"
            "TBLPROPERTIES ('table_type'='ICEBERG', 'format'='parquet', 'write_compression'='snappy')")


def batch_filter(table, batch_id, shop, ingested_at, alias=''):
    """Literal partition bounds avoid scanning every ingestion month on retries."""
    from datetime import datetime
    date = datetime.fromisoformat(ingested_at)
    start = date.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
    prefix = alias + '.' if alias else ''
    predicate = f"{prefix}brand_id='dunn_brothers' AND {prefix}shop_domain={quoted(shop)} AND {prefix}source_batch_id={quoted(batch_id)}"
    if table != BATCHES:
        predicate += f" AND {prefix}ingested_at >= TIMESTAMP '{start:%Y-%m-%d %H:%M:%S}' AND {prefix}ingested_at < TIMESTAMP '{end:%Y-%m-%d %H:%M:%S}'"
    return predicate


def merge_sql(table, rows, partition_scoped=False, include_fulfillments=None, include_financials=None):
    if not rows or len(rows) > 100:
        raise ValueError("Only bounded 1–100 row statements are supported")
    schema = schema_for(table, include_fulfillments, include_financials)
    columns = ", ".join(name for name, _ in schema)
    values = ",\n".join("(" + ", ".join(literal(row[name], kind) for name, kind in schema) + ")" for row in rows)
    on = " AND ".join(f"t.{key} = s.{key}" for key in KEYS[table])
    if partition_scoped:
        first = rows[0]
        fields = ("brand_id", "shop_domain", "source_batch_id") + (() if table == BATCHES else ("ingested_at",))
        if any(any(row[name] != first[name] for name in fields) for row in rows):
            raise ValueError("A statement must belong to one batch and ingestion timestamp")
        predicate = batch_filter(table, first['source_batch_id'], first['shop_domain'],
                                 first.get('ingested_at', first.get('published_at')), alias='t')
        on += " AND " + predicate
    sql = (f"MERGE INTO {DATABASE}.{table} t USING (VALUES\n{values}\n) s ({columns}) ON {on}\n"
           f"WHEN NOT MATCHED THEN INSERT ({columns}) VALUES (" + ", ".join(f"s.{name}" for name, _ in schema) + ")")
    if len(sql.encode()) > 250_000:
        raise ValueError("Query exceeds conservative SQL size limit")
    return sql
