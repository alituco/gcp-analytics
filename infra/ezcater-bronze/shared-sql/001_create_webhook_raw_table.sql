-- Original webhook events; the partition template excludes enriched child paths.
CREATE EXTERNAL TABLE gcp_raw.ezcater_webhook_raw_v1 (
  raw_line string
)
PARTITIONED BY (
  brand_key string,
  webhook_received_date string,
  webhook_received_hour string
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
  'projection.webhook_received_date.type' = 'date',
  'projection.webhook_received_date.format' = 'yyyy-MM-dd',
  'projection.webhook_received_date.range' = '2026-09-01,NOW',
  'projection.webhook_received_date.interval' = '1',
  'projection.webhook_received_date.interval.unit' = 'DAYS',
  'projection.webhook_received_hour.type' = 'integer',
  'projection.webhook_received_hour.range' = '0,23',
  'projection.webhook_received_hour.digits' = '2',
  'storage.location.template' = 's3://gcp-lake-dev/raw/landing/ezcater/${brand_key}/received_date=${webhook_received_date}/hour=${webhook_received_hour}/'
)
