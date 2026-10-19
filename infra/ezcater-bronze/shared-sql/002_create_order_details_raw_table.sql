-- Lossless GraphQL order-detail envelopes, one minified JSON object per line.
CREATE EXTERNAL TABLE gcp_raw.ezcater_order_details_raw_v1 (
  raw_line string
)
PARTITIONED BY (
  brand_key string,
  detail_partition_date string
)
ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.RegexSerDe'
WITH SERDEPROPERTIES (
  'input.regex' = '(.*)'
)
STORED AS INPUTFORMAT 'org.apache.hadoop.mapred.TextInputFormat'
OUTPUTFORMAT 'org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat'
LOCATION 's3://gcp-lake-dev/raw/landing/ezcater/'
TBLPROPERTIES (
  'projection.enabled' = 'true',
  'projection.brand_key.type' = 'enum',
  'projection.brand_key.values' = 'rusty_taco,dunn_brothers,mooyah',
  'projection.detail_partition_date.type' = 'date',
  'projection.detail_partition_date.format' = 'yyyy-MM-dd',
  'projection.detail_partition_date.range' = '2026-09-01,NOW',
  'projection.detail_partition_date.interval' = '1',
  'projection.detail_partition_date.interval.unit' = 'DAYS',
  'storage.location.template' = 's3://gcp-lake-dev/raw/landing/ezcater/${brand_key}/order_details/received_date=${detail_partition_date}/'
)
