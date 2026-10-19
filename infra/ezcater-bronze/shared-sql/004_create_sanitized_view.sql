-- Typed, non-PII projection used as the physical Bronze source.
CREATE OR REPLACE VIEW gcp_raw.ezcater_order_details_sanitized_v1 AS
WITH raw_rows AS (
  SELECT
    brand_key,
    raw_line,
    TRY(json_parse(raw_line)) AS payload_json,
    detail_partition_date,
    "$path" AS source_order_details_s3_path
  FROM gcp_raw.ezcater_order_details_raw_v1
),
source_rows AS (
  SELECT
    brand_key,
    raw_line,
    payload_json,
    detail_partition_date,
    source_order_details_s3_path,
    COALESCE(
      TRY_CAST(
        json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.orderItems'
        ) AS ARRAY(JSON)
      ),
      CAST(ARRAY[] AS ARRAY(JSON))
    ) AS raw_order_items,
    COALESCE(
      TRY_CAST(
        json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.feesAndDiscounts'
        ) AS ARRAY(JSON)
      ),
      CAST(ARRAY[] AS ARRAY(JSON))
    ) AS raw_fees_discounts,
    COALESCE(
      TRY_CAST(
        json_extract(
          payload_json,
          '$.graphql_response.data.order.catererCart.tableware.tablewareChoices'
        ) AS ARRAY(JSON)
      ),
      CAST(ARRAY[] AS ARRAY(JSON))
    ) AS raw_tableware_choices
  FROM raw_rows
  WHERE payload_json IS NOT NULL
),
parsed_rows AS (
  SELECT
    brand_key,
    raw_line,
    payload_json,
    detail_partition_date,
    source_order_details_s3_path,
    raw_order_items,
    raw_fees_discounts,
    raw_tableware_choices,
    json_extract_scalar(payload_json, '$.source.notification_id')
      AS envelope_notification_id,
    json_extract_scalar(payload_json, '$.source.event_key')
      AS envelope_webhook_event_key,
    json_extract_scalar(payload_json, '$.source.source_s3_key')
      AS source_webhook_s3_key,
    CAST(
      TRY(
        from_iso8601_timestamp(
          json_extract_scalar(payload_json, '$.source.webhook_occurred_at')
        )
      ) AS timestamp(3)
    ) AS envelope_webhook_occurred_at_utc,
    CAST(
      TRY(
        from_iso8601_timestamp(
          json_extract_scalar(payload_json, '$.captured_at_utc')
        )
      ) AS timestamp(3)
    ) AS captured_at_utc,
    CAST(
      TRY(
        from_iso8601_timestamp(
          json_extract_scalar(
            payload_json,
            '$.graphql_response.data.order.event.timestamp'
          )
        )
      ) AS timestamp(3)
    ) AS event_timestamp_utc,
    CAST(
      TRY(
        from_iso8601_timestamp(
          json_extract_scalar(
            payload_json,
            '$.graphql_response.data.order.event.catererHandoffFoodTime'
          )
        )
      ) AS timestamp(3)
    ) AS handoff_at_utc
  FROM source_rows
),
joined_rows AS (
  SELECT
    details.*,
    webhook.webhook_event_key AS raw_webhook_event_key,
    webhook.webhook_occurred_at_utc AS raw_webhook_occurred_at_utc,
    webhook.webhook_received_date,
    webhook.webhook_received_hour
  FROM parsed_rows AS details
  LEFT JOIN gcp_raw.ezcater_webhook_events_v1 AS webhook
    ON webhook.source_webhook_s3_key = details.source_webhook_s3_key
    AND webhook.brand_key = details.brand_key
)
SELECT
  brand_key,
  envelope_notification_id AS notification_id,
  COALESCE(raw_webhook_event_key, envelope_webhook_event_key)
    AS webhook_event_key,
  CASE
    WHEN raw_webhook_event_key IS NOT NULL THEN 'raw_webhook'
    ELSE 'envelope_fallback'
  END AS webhook_event_key_source,
  COALESCE(
    raw_webhook_occurred_at_utc,
    envelope_webhook_occurred_at_utc
  ) AS webhook_occurred_at_utc,
  CASE
    WHEN raw_webhook_occurred_at_utc IS NOT NULL THEN 'raw_webhook'
    ELSE 'envelope_fallback'
  END AS webhook_occurred_at_source,
  COALESCE(
    webhook_received_date,
    TRY_CAST(detail_partition_date AS date)
  ) AS source_received_date,
  webhook_received_hour AS source_received_hour,
  TRY_CAST(detail_partition_date AS date) AS detail_partition_date,
  captured_at_utc,
  date_diff(
    'second',
    COALESCE(
      raw_webhook_occurred_at_utc,
      envelope_webhook_occurred_at_utc
    ),
    captured_at_utc
  )
    AS capture_lag_seconds,
  json_extract_scalar(payload_json, '$.request.order_id') AS request_order_id,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.uuid'
  ) AS order_id,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.deliveryId'
  ) AS delivery_id,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.orderNumber'
  ) AS order_number,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.orderSourceType'
  ) AS order_source_type,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.lifecycle.orderIsCurrently'
  ) AS lifecycle_current_at_capture,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.caterer.uuid'
  ) AS caterer_id,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.caterer.storeNumber'
  ) AS store_number,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.caterer.name'
  ) AS store_name,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.caterer.live'
    ) AS boolean
  ) AS store_live,
  event_timestamp_utc,
  handoff_at_utc,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.event.timeZoneIdentifier'
  ) AS event_timezone_id,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.event.timeZoneOffset'
  ) AS event_timezone_offset,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.event.orderType'
  ) AS order_type,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.event.thirdPartyDeliveryPartner'
  ) AS third_party_delivery_partner,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.event.headcount'
    ) AS integer
  ) AS headcount,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.isTaxExempt'
    ) AS boolean
  ) AS is_tax_exempt,
  json_extract_scalar(
    payload_json,
    '$.graphql_response.data.order.totals.customerTotalDue.currency'
  ) AS currency,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.subTotal.subunitsV2'
    ) AS bigint
  ) AS subtotal_cents,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.salesTax.subunitsV2'
    ) AS bigint
  ) AS sales_tax_cents,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.salesTaxRemittance.subunitsV2'
    ) AS bigint
  ) AS sales_tax_remittance_cents,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.tip.subunitsV2'
    ) AS bigint
  ) AS tip_cents,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.pointOfSaleIntegrationFee.subunitsV2'
    ) AS bigint
  ) AS pos_integration_fee_cents,
  TRY_CAST(
    json_extract_scalar(
      payload_json,
      '$.graphql_response.data.order.totals.customerTotalDue.subunitsV2'
    ) AS bigint
  ) AS customer_total_due_cents,
  TRY_CAST(
    round(
      TRY_CAST(
        json_extract_scalar(
          payload_json,
          '$.graphql_response.data.order.catererCart.totals.catererTotalDue'
        ) AS decimal(18, 2)
      ) * 100,
      0
    ) AS bigint
  ) AS caterer_total_due_cents,
  TRANSFORM(
    raw_order_items,
    item -> CAST(
      ROW(
        json_extract_scalar(item, '$.uuid'),
        json_extract_scalar(item, '$.name'),
        json_extract_scalar(item, '$.menuItemSizeId'),
        json_extract_scalar(item, '$.menuItemSizeName'),
        json_extract_scalar(item, '$.posItemId'),
        TRY_CAST(json_extract_scalar(item, '$.quantity') AS bigint),
        json_extract_scalar(item, '$.totalInSubunits.currency'),
        TRY_CAST(
          json_extract_scalar(item, '$.totalInSubunits.subunitsV2') AS bigint
        ),
        TRANSFORM(
          COALESCE(
            TRY_CAST(
              json_extract(item, '$.customizations') AS ARRAY(JSON)
            ),
            CAST(ARRAY[] AS ARRAY(JSON))
          ),
          customization -> CAST(
            ROW(
              json_extract_scalar(customization, '$.customizationId'),
              json_extract_scalar(customization, '$.customizationTypeId'),
              json_extract_scalar(customization, '$.customizationTypeName'),
              json_extract_scalar(customization, '$.name'),
              json_extract_scalar(customization, '$.posCustomizationId'),
              TRY_CAST(
                json_extract_scalar(customization, '$.quantity') AS bigint
              )
            ) AS ROW(
              customization_id varchar,
              customization_type_id varchar,
              customization_type_name varchar,
              customization_name varchar,
              pos_customization_id varchar,
              quantity bigint
            )
          )
        )
      ) AS ROW(
        item_id varchar,
        item_name varchar,
        menu_item_size_id varchar,
        menu_item_size_name varchar,
        pos_item_id varchar,
        quantity bigint,
        currency varchar,
        total_cents bigint,
        customizations ARRAY(ROW(
          customization_id varchar,
          customization_type_id varchar,
          customization_type_name varchar,
          customization_name varchar,
          pos_customization_id varchar,
          quantity bigint
        ))
      )
    )
  ) AS order_items,
  TRANSFORM(
    raw_fees_discounts,
    fee -> CAST(
      ROW(
        json_extract_scalar(fee, '$.name'),
        json_extract_scalar(fee, '$.cost.currency'),
        TRY_CAST(
          json_extract_scalar(fee, '$.cost.subunitsV2') AS bigint
        )
      ) AS ROW(
        fee_name varchar,
        currency varchar,
        amount_cents bigint
      )
    )
  ) AS fees_discounts,
  TRANSFORM(
    raw_tableware_choices,
    choice -> CAST(
      ROW(
        json_extract_scalar(choice, '$.choiceUuid'),
        json_extract_scalar(choice, '$.name'),
        TRY_CAST(json_extract_scalar(choice, '$.isIncluded') AS boolean),
        TRY_CAST(json_extract_scalar(choice, '$.itemCount') AS integer)
      ) AS ROW(
        choice_id varchar,
        choice_name varchar,
        is_included boolean,
        item_count integer
      )
    )
  ) AS tableware_choices,
  cardinality(raw_order_items) AS item_row_count,
  cardinality(raw_fees_discounts) AS fee_discount_count,
  cardinality(raw_tableware_choices) AS tableware_choice_count,
  source_webhook_s3_key,
  source_order_details_s3_path,
  json_extract_scalar(payload_json, '$.schema_version') AS source_schema_version,
  json_extract_scalar(payload_json, '$.record_type') AS source_record_type,
  json_extract_scalar(payload_json, '$.request.operation_name')
    AS graphql_operation_name,
  json_extract_scalar(payload_json, '$.request.endpoint') AS graphql_endpoint,
  to_hex(sha256(to_utf8(raw_line))) AS source_payload_sha256
FROM joined_rows
WHERE json_extract_scalar(payload_json, '$.schema_version')
  = 'ezcater_order_details_v1'
