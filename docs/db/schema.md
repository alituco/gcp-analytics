> Raw schema capture. This may lag behind Neon. For source-sensitive work,
> query Neon directly or use `docs/DATA_SOURCES.md` as the curated guide.

## Metric reliability additions

Migrations `0031` and `0032` make the invoice history schema reproducible and
add the shared labor/invoice reliability contract:

- `public.store_metric_source_periods`: effective-dated expected source and
  availability per store and metric.
- `public.metric_quality_policies`: versioned completeness, freshness, peer,
  and 14-day invoice-activity rules.
- `public.metric_ingestion_store_observations`: normalized per-store extraction
  outcomes.
- `public.metric_quality_attestations`: bounded, audited verified-zero
  decisions.
- Invoice headers and items include `source_active`,
  `last_seen_invoice_run_id`, and `source_removed_at` for recoverable
  authoritative range synchronization.

See [the metric reliability ADR](../adr/metric-reliability-and-missing-data.md)
for calculation and missing-data semantics. The remainder of this file is an
older raw `\d` capture and should not override the numbered migrations.

neondb=> \d 
                          List of relations
 Schema |               Name                |   Type   |    Owner     
--------+-----------------------------------+----------+--------------
 public | brands                            | table    | neondb_owner
 public | daily_store_metrics               | table    | neondb_owner
 public | fiscal_periods                    | table    | neondb_owner
 public | franchisee_store_access           | table    | neondb_owner
 public | franchisees                       | table    | neondb_owner
 public | franchisees_id_seq                | sequence | neondb_owner
 public | hourly_store_metrics              | table    | neondb_owner
 public | plum_daily_store_sales            | table    | neondb_owner
 public | plum_daily_store_sales_id_seq     | sequence | neondb_owner
 public | plum_ingestion_configs            | table    | neondb_owner
 public | plum_ingestion_configs_id_seq     | sequence | neondb_owner
 public | plum_ingestion_runs               | table    | neondb_owner
 public | plum_ingestion_runs_id_seq        | sequence | neondb_owner
 public | report_delivery_config_stores     | table    | neondb_owner
 public | report_delivery_configs           | table    | neondb_owner
 public | report_delivery_configs_id_seq    | sequence | neondb_owner
 public | report_delivery_recipients        | table    | neondb_owner
 public | report_delivery_recipients_id_seq | sequence | neondb_owner
 public | report_delivery_runs              | table    | neondb_owner
 public | report_delivery_runs_id_seq       | sequence | neondb_owner
 public | report_delivery_selected_stores   | table    | neondb_owner
 public | stores                            | table    | neondb_owner
 public | stores_id_seq                     | sequence | neondb_owner
 public | users                             | table    | neondb_owner
 public | users_id_seq                      | sequence | neondb_owner
(25 rows)

neondb=> \d brands
                          Table "public.brands"
    Column    |           Type           | Collation | Nullable | Default 
--------------+--------------------------+-----------+----------+---------
 brand_key    | text                     |           | not null | 
 display_name | text                     |           | not null | 
 is_active    | boolean                  |           | not null | true
 created_at   | timestamp with time zone |           | not null | now()
 updated_at   | timestamp with time zone |           | not null | now()
Indexes:
    "brands_pkey" PRIMARY KEY, btree (brand_key)
Referenced by:
    TABLE "fiscal_periods" CONSTRAINT "fiscal_periods_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    TABLE "plum_daily_store_sales" CONSTRAINT "plum_daily_store_sales_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    TABLE "plum_ingestion_configs" CONSTRAINT "plum_ingestion_configs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    TABLE "plum_ingestion_runs" CONSTRAINT "plum_ingestion_runs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    TABLE "report_delivery_configs" CONSTRAINT "report_delivery_configs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    TABLE "stores" CONSTRAINT "stores_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT

neondb=> \d daily_store_metrics
                    Table "public.daily_store_metrics"
    Column    |           Type           | Collation | Nullable | Default 
--------------+--------------------------+-----------+----------+---------
 brand        | text                     |           | not null | 
 store_name   | text                     |           | not null | 
 day          | date                     |           | not null | 
 orders_count | integer                  |           | not null | 0
 net_sales    | numeric(14,2)            |           | not null | 0
 taxes        | numeric(14,2)            |           | not null | 0
 discounts    | numeric(14,2)            |           | not null | 0
 gross_sales  | numeric(14,2)            |           | not null | 0
 tips         | numeric(14,2)            |           | not null | 0
 updated_at   | timestamp with time zone |           | not null | now()
Indexes:
    "daily_store_metrics_pkey" PRIMARY KEY, btree (brand, store_name, day)
    "daily_store_metrics_day_idx" btree (brand, day DESC)
    "daily_store_metrics_store_day_idx" btree (brand, store_name, day DESC)

neondb=> \d fiscal_periods
                        Table "public.fiscal_periods"
     Column      |           Type           | Collation | Nullable | Default 
-----------------+--------------------------+-----------+----------+---------
 brand_key       | text                     |           | not null | 
 fiscal_year     | integer                  |           | not null | 
 period_number   | integer                  |           | not null | 
 quarter_number  | integer                  |           | not null | 
 weeks_in_period | integer                  |           | not null | 
 start_date      | date                     |           | not null | 
 end_date        | date                     |           | not null | 
 created_at      | timestamp with time zone |           | not null | now()
 updated_at      | timestamp with time zone |           | not null | now()
Indexes:
    "fiscal_periods_pkey" PRIMARY KEY, btree (brand_key, fiscal_year, period_number)
    "fiscal_periods_brand_dates_idx" btree (brand_key, start_date, end_date)
Check constraints:
    "fiscal_periods_date_order_chk" CHECK (start_date <= end_date)
    "fiscal_periods_period_number_check" CHECK (period_number >= 1 AND period_number <= 12)
    "fiscal_periods_quarter_number_check" CHECK (quarter_number >= 1 AND quarter_number <= 4)
    "fiscal_periods_weeks_in_period_check" CHECK (weeks_in_period > 0)
Foreign-key constraints:
    "fiscal_periods_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT

neondb=> \d franchisee_store_access
                        Table "public.franchisee_store_access"
       Column       |           Type           | Collation | Nullable |    Default     
--------------------+--------------------------+-----------+----------+----------------
 franchisee_id      | bigint                   |           | not null | 
 store_id           | bigint                   |           | not null | 
 access_role        | text                     |           | not null | 'viewer'::text
 created_by_user_id | bigint                   |           |          | 
 created_at         | timestamp with time zone |           | not null | now()
 expires_at         | timestamp with time zone |           |          | 
Indexes:
    "franchisee_store_access_pkey" PRIMARY KEY, btree (franchisee_id, store_id)
    "franchisee_store_access_franchisee_idx" btree (franchisee_id)
    "franchisee_store_access_store_idx" btree (store_id)
Foreign-key constraints:
    "franchisee_store_access_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    "franchisee_store_access_franchisee_id_fkey" FOREIGN KEY (franchisee_id) REFERENCES franchisees(id) ON DELETE CASCADE
    "franchisee_store_access_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE

neondb=> \d franchisees
                                       Table "public.franchisees"
   Column   |           Type           | Collation | Nullable |                 Default                 
------------+--------------------------+-----------+----------+-----------------------------------------
 id         | bigint                   |           | not null | nextval('franchisees_id_seq'::regclass)
 name       | text                     |           | not null | 
 is_active  | boolean                  |           | not null | true
 created_at | timestamp with time zone |           | not null | now()
 updated_at | timestamp with time zone |           | not null | now()
Indexes:
    "franchisees_pkey" PRIMARY KEY, btree (id)
    "franchisees_name_key" UNIQUE CONSTRAINT, btree (name)
Referenced by:
    TABLE "franchisee_store_access" CONSTRAINT "franchisee_store_access_franchisee_id_fkey" FOREIGN KEY (franchisee_id) REFERENCES franchisees(id) ON DELETE CASCADE
    TABLE "stores" CONSTRAINT "stores_owner_franchisee_id_fkey" FOREIGN KEY (owner_franchisee_id) REFERENCES franchisees(id) ON DELETE RESTRICT
    TABLE "users" CONSTRAINT "users_franchisee_id_fkey" FOREIGN KEY (franchisee_id) REFERENCES franchisees(id) ON DELETE SET NULL

neondb=> \d hourly_store_metrics
                     Table "public.hourly_store_metrics"
      Column      |           Type           | Collation | Nullable | Default 
------------------+--------------------------+-----------+----------+---------
 brand            | text                     |           | not null | 
 store_name       | text                     |           | not null | 
 hour             | timestamp with time zone |           | not null | 
 orders_count     | integer                  |           | not null | 0
 items_sold_count | integer                  |           | not null | 0
 net_sales        | numeric(14,2)            |           | not null | 0
 taxes            | numeric(14,2)            |           | not null | 0
 discounts        | numeric(14,2)            |           | not null | 0
 gross_sales      | numeric(14,2)            |           | not null | 0
 tips             | numeric(14,2)            |           | not null | 0
 updated_at       | timestamp with time zone |           | not null | now()
Indexes:
    "hourly_store_metrics_pkey" PRIMARY KEY, btree (brand, store_name, hour)
    "hourly_store_metrics_hour_idx" btree (brand, hour DESC)
    "hourly_store_metrics_store_hour_idx" btree (brand, store_name, hour DESC)

neondb=> \d plum_
plum_daily_store_sales                 plum_ingestion_configs                 plum_ingestion_runs_brand_created_idx 
plum_daily_store_sales_brand_day_idx   plum_ingestion_configs_brand_idx       plum_ingestion_runs_brand_target_idx  
plum_daily_store_sales_id_seq          plum_ingestion_configs_brand_key_key   plum_ingestion_runs_id_seq            
plum_daily_store_sales_pkey            plum_ingestion_configs_id_seq          plum_ingestion_runs_pkey              
plum_daily_store_sales_store_day_idx   plum_ingestion_configs_pkey            plum_ingestion_runs_status_created_idx
plum_daily_store_sales_uq              plum_ingestion_runs                   
neondb=> \d plum_daily_store_sales
                                        Table "public.plum_daily_store_sales"
    Column     |           Type           | Collation | Nullable |                      Default                       
---------------+--------------------------+-----------+----------+----------------------------------------------------
 id            | bigint                   |           | not null | nextval('plum_daily_store_sales_id_seq'::regclass)
 brand_key     | text                     |           | not null | 
 store_id      | bigint                   |           | not null | 
 business_date | date                     |           | not null | 
 trans_count   | integer                  |           | not null | 
 net_sales     | numeric(14,2)            |           | not null | 
 gross_sales   | numeric(14,2)            |           | not null | 
 tax           | numeric(14,2)            |           | not null | 
 scraped_at    | timestamp with time zone |           | not null | now()
 created_at    | timestamp with time zone |           | not null | now()
 updated_at    | timestamp with time zone |           | not null | now()
Indexes:
    "plum_daily_store_sales_pkey" PRIMARY KEY, btree (id)
    "plum_daily_store_sales_brand_day_idx" btree (brand_key, business_date DESC)
    "plum_daily_store_sales_store_day_idx" btree (store_id, business_date DESC)
    "plum_daily_store_sales_uq" UNIQUE CONSTRAINT, btree (brand_key, store_id, business_date)
Check constraints:
    "plum_daily_store_sales_business_date_check" CHECK (business_date >= '2025-01-01'::date)
    "plum_daily_store_sales_gross_sales_check" CHECK (gross_sales >= 0::numeric)
    "plum_daily_store_sales_net_sales_check" CHECK (net_sales >= 0::numeric)
    "plum_daily_store_sales_tax_check" CHECK (tax >= 0::numeric)
    "plum_daily_store_sales_trans_count_check" CHECK (trans_count >= 0)
Foreign-key constraints:
    "plum_daily_store_sales_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "plum_daily_store_sales_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE RESTRICT

neondb=> \d plum_ingestion_configs
                                           Table "public.plum_ingestion_configs"
       Column        |           Type           | Collation | Nullable |                      Default                       
---------------------+--------------------------+-----------+----------+----------------------------------------------------
 id                  | bigint                   |           | not null | nextval('plum_ingestion_configs_id_seq'::regclass)
 brand_key           | text                     |           | not null | 
 enabled             | boolean                  |           | not null | false
 schedule_time_local | text                     |           | not null | '03:30'::text
 schedule_timezone   | text                     |           | not null | 'America/Phoenix'::text
 created_by_user_id  | bigint                   |           |          | 
 updated_by_user_id  | bigint                   |           |          | 
 created_at          | timestamp with time zone |           | not null | now()
 updated_at          | timestamp with time zone |           | not null | now()
Indexes:
    "plum_ingestion_configs_pkey" PRIMARY KEY, btree (id)
    "plum_ingestion_configs_brand_idx" btree (brand_key)
    "plum_ingestion_configs_brand_key_key" UNIQUE CONSTRAINT, btree (brand_key)
Check constraints:
    "plum_ingestion_configs_time_format_chk" CHECK (schedule_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'::text)
Foreign-key constraints:
    "plum_ingestion_configs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "plum_ingestion_configs_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    "plum_ingestion_configs_updated_by_user_id_fkey" FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL

neondb=> \d plum_ingestion_runs
                                            Table "public.plum_ingestion_runs"
        Column        |           Type           | Collation | Nullable |                     Default                     
----------------------+--------------------------+-----------+----------+-------------------------------------------------
 id                   | bigint                   |           | not null | nextval('plum_ingestion_runs_id_seq'::regclass)
 brand_key            | text                     |           | not null | 
 trigger_type         | text                     |           | not null | 
 target_busi_date     | date                     |           | not null | 
 status               | text                     |           | not null | 'pending'::text
 requested_by_user_id | bigint                   |           |          | 
 started_at           | timestamp with time zone |           |          | 
 finished_at          | timestamp with time zone |           |          | 
 rows_attempted       | integer                  |           | not null | 0
 rows_upserted        | integer                  |           | not null | 0
 rows_failed          | integer                  |           | not null | 0
 error_text           | text                     |           |          | 
 created_at           | timestamp with time zone |           | not null | now()
Indexes:
    "plum_ingestion_runs_pkey" PRIMARY KEY, btree (id)
    "plum_ingestion_runs_brand_created_idx" btree (brand_key, created_at DESC)
    "plum_ingestion_runs_brand_target_idx" btree (brand_key, target_busi_date DESC)
    "plum_ingestion_runs_status_created_idx" btree (status, created_at DESC)
Check constraints:
    "plum_ingestion_runs_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'running'::text, 'succeeded'::text, 'failed'::text]))
    "plum_ingestion_runs_trigger_type_check" CHECK (trigger_type = ANY (ARRAY['manual'::text, 'scheduled'::text]))
Foreign-key constraints:
    "plum_ingestion_runs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "plum_ingestion_runs_requested_by_user_id_fkey" FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL

neondb=> \d report_delivery_config_stores
              Table "public.report_delivery_config_stores"
   Column   |           Type           | Collation | Nullable | Default 
------------+--------------------------+-----------+----------+---------
 config_id  | bigint                   |           | not null | 
 store_id   | bigint                   |           | not null | 
 created_at | timestamp with time zone |           | not null | now()
Indexes:
    "report_delivery_config_stores_pkey" PRIMARY KEY, btree (config_id, store_id)
    "report_delivery_config_stores_store_idx" btree (store_id)
Foreign-key constraints:
    "report_delivery_config_stores_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE
    "report_delivery_config_stores_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE

neondb=> \d report_delivery_configs
                                           Table "public.report_delivery_configs"
       Column        |           Type           | Collation | Nullable |                       Default                       
---------------------+--------------------------+-----------+----------+-----------------------------------------------------
 id                  | bigint                   |           | not null | nextval('report_delivery_configs_id_seq'::regclass)
 brand_key           | text                     |           | not null | 
 report_key          | text                     |           | not null | 
 store_mode          | text                     |           | not null | 'include'::text
 schedule_enabled    | boolean                  |           | not null | false
 schedule_cron       | text                     |           |          | 
 schedule_timezone   | text                     |           | not null | 'America/Phoenix'::text
 manual_send_enabled | boolean                  |           | not null | true
 is_active           | boolean                  |           | not null | true
 created_by_user_id  | bigint                   |           |          | 
 updated_by_user_id  | bigint                   |           |          | 
 created_at          | timestamp with time zone |           | not null | now()
 updated_at          | timestamp with time zone |           | not null | now()
Indexes:
    "report_delivery_configs_pkey" PRIMARY KEY, btree (id)
    "report_delivery_configs_brand_key_report_key_key" UNIQUE CONSTRAINT, btree (brand_key, report_key)
Check constraints:
    "report_delivery_configs_check" CHECK (schedule_enabled = false OR schedule_cron IS NOT NULL)
    "report_delivery_configs_store_mode_check" CHECK (store_mode = ANY (ARRAY['include'::text, 'exclude'::text]))
Foreign-key constraints:
    "report_delivery_configs_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "report_delivery_configs_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    "report_delivery_configs_updated_by_user_id_fkey" FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
Referenced by:
    TABLE "report_delivery_config_stores" CONSTRAINT "report_delivery_config_stores_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE
    TABLE "report_delivery_recipients" CONSTRAINT "report_delivery_recipients_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE
    TABLE "report_delivery_runs" CONSTRAINT "report_delivery_runs_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE RESTRICT
    TABLE "report_delivery_selected_stores" CONSTRAINT "report_delivery_selected_stores_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE

neondb=> \d report_delivery_recipients
                                       Table "public.report_delivery_recipients"
   Column   |           Type           | Collation | Nullable |                        Default                         
------------+--------------------------+-----------+----------+--------------------------------------------------------
 id         | bigint                   |           | not null | nextval('report_delivery_recipients_id_seq'::regclass)
 config_id  | bigint                   |           | not null | 
 email      | text                     |           | not null | 
 is_active  | boolean                  |           | not null | true
 created_at | timestamp with time zone |           | not null | now()
 updated_at | timestamp with time zone |           | not null | now()
Indexes:
    "report_delivery_recipients_pkey" PRIMARY KEY, btree (id)
    "report_delivery_recipients_cfg_email_uq" UNIQUE, btree (config_id, lower(email))
Foreign-key constraints:
    "report_delivery_recipients_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE

neondb=> \d report_delivery_r
report_delivery_recipients              report_delivery_recipients_pkey         report_delivery_runs_id_seq            
report_delivery_recipients_cfg_email_uq report_delivery_runs                    report_delivery_runs_pkey              
report_delivery_recipients_id_seq       report_delivery_runs_cfg_created_idx    report_delivery_runs_status_created_idx
neondb=> \d report_delivery_runs
                                            Table "public.report_delivery_runs"
        Column        |           Type           | Collation | Nullable |                     Default                      
----------------------+--------------------------+-----------+----------+--------------------------------------------------
 id                   | bigint                   |           | not null | nextval('report_delivery_runs_id_seq'::regclass)
 config_id            | bigint                   |           | not null | 
 trigger_type         | text                     |           | not null | 
 requested_by_user_id | bigint                   |           |          | 
 as_of_date           | date                     |           | not null | 
 status               | text                     |           | not null | 'queued'::text
 error_text           | text                     |           |          | 
 started_at           | timestamp with time zone |           |          | 
 finished_at          | timestamp with time zone |           |          | 
 created_at           | timestamp with time zone |           | not null | now()
Indexes:
    "report_delivery_runs_pkey" PRIMARY KEY, btree (id)
    "report_delivery_runs_cfg_created_idx" btree (config_id, created_at DESC)
    "report_delivery_runs_status_created_idx" btree (status, created_at DESC)
Check constraints:
    "report_delivery_runs_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text]))
    "report_delivery_runs_trigger_type_check" CHECK (trigger_type = ANY (ARRAY['manual'::text, 'scheduled'::text]))
Foreign-key constraints:
    "report_delivery_runs_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE RESTRICT
    "report_delivery_runs_requested_by_user_id_fkey" FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL

neondb=> \d report_delivery_selected_stores
              Table "public.report_delivery_selected_stores"
    Column    |           Type           | Collation | Nullable | Default 
--------------+--------------------------+-----------+----------+---------
 config_id    | bigint                   |           | not null | 
 store_id_num | integer                  |           | not null | 
 created_at   | timestamp with time zone |           | not null | now()
Indexes:
    "report_delivery_selected_stores_pkey" PRIMARY KEY, btree (config_id, store_id_num)
    "report_delivery_selected_stores_store_id_num_idx" btree (store_id_num)
Foreign-key constraints:
    "report_delivery_selected_stores_config_id_fkey" FOREIGN KEY (config_id) REFERENCES report_delivery_configs(id) ON DELETE CASCADE

neondb=> \d stores
                                           Table "public.stores"
       Column        |           Type           | Collation | Nullable |              Default               
---------------------+--------------------------+-----------+----------+------------------------------------
 id                  | bigint                   |           | not null | nextval('stores_id_seq'::regclass)
 store_key           | text                     |           | not null | 
 display_name        | text                     |           | not null | 
 owner_franchisee_id | bigint                   |           | not null | 
 is_active           | boolean                  |           | not null | true
 created_at          | timestamp with time zone |           | not null | now()
 updated_at          | timestamp with time zone |           | not null | now()
 brand_key           | text                     |           | not null | 'rusty_taco'::text
 comp                | boolean                  |           | not null | true
Indexes:
    "stores_pkey" PRIMARY KEY, btree (id)
    "idx_stores_brand_active_comp" btree (brand_key, is_active, comp)
    "stores_brand_idx" btree (brand_key)
    "stores_brand_store_key_uniq" UNIQUE, btree (brand_key, store_key)
    "stores_owner_franchisee_idx" btree (owner_franchisee_id)
    "stores_rusty_norm_key_uniq" UNIQUE, btree (brand_key, COALESCE(NULLIF(ltrim(store_key, '0'::text), ''::text), '0'::text)) WHERE brand_key = 'rusty_taco'::text AND store_key ~ '^[0-9]+$'::text
Foreign-key constraints:
    "stores_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "stores_owner_franchisee_id_fkey" FOREIGN KEY (owner_franchisee_id) REFERENCES franchisees(id) ON DELETE RESTRICT
Referenced by:
    TABLE "serving.fact_store_day_channel" CONSTRAINT "fact_store_day_channel_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id)
    TABLE "serving.fact_store_day" CONSTRAINT "fact_store_day_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id)
    TABLE "serving.fact_store_hour" CONSTRAINT "fact_store_hour_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id)
    TABLE "franchisee_store_access" CONSTRAINT "franchisee_store_access_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    TABLE "plum_daily_store_sales" CONSTRAINT "plum_daily_store_sales_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE RESTRICT
    TABLE "report_delivery_config_stores" CONSTRAINT "report_delivery_config_stores_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
    TABLE "serving.store_comp_day" CONSTRAINT "store_comp_day_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id)

neondb=> \d users
                                        Table "public.users"
    Column     |           Type           | Collation | Nullable |              Default              
---------------+--------------------------+-----------+----------+-----------------------------------
 id            | bigint                   |           | not null | nextval('users_id_seq'::regclass)
 email         | text                     |           | not null | 
 password_hash | text                     |           | not null | 
 role          | text                     |           | not null | 'admin'::text
 is_active     | boolean                  |           | not null | true
 created_at    | timestamp with time zone |           | not null | now()
 updated_at    | timestamp with time zone |           | not null | now()
 franchisee_id | bigint                   |           |          | 
Indexes:
    "users_pkey" PRIMARY KEY, btree (id)
    "users_email_idx" btree (email)
    "users_email_key" UNIQUE CONSTRAINT, btree (email)
    "users_franchisee_idx" btree (franchisee_id)
Foreign-key constraints:
    "users_franchisee_id_fkey" FOREIGN KEY (franchisee_id) REFERENCES franchisees(id) ON DELETE SET NULL
Referenced by:
    TABLE "franchisee_store_access" CONSTRAINT "franchisee_store_access_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "plum_ingestion_configs" CONSTRAINT "plum_ingestion_configs_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "plum_ingestion_configs" CONSTRAINT "plum_ingestion_configs_updated_by_user_id_fkey" FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "plum_ingestion_runs" CONSTRAINT "plum_ingestion_runs_requested_by_user_id_fkey" FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "report_delivery_configs" CONSTRAINT "report_delivery_configs_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "report_delivery_configs" CONSTRAINT "report_delivery_configs_updated_by_user_id_fkey" FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    TABLE "report_delivery_runs" CONSTRAINT "report_delivery_runs_requested_by_user_id_fkey" FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL

neondb=>
