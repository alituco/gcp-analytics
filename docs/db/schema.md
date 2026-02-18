neondb=> \d
                     List of relations
 Schema |          Name           |   Type   |    Owner     
--------+-------------------------+----------+--------------
 public | brands                  | table    | neondb_owner
 public | daily_store_metrics     | table    | neondb_owner
 public | franchisee_store_access | table    | neondb_owner
 public | franchisees             | table    | neondb_owner
 public | franchisees_id_seq      | sequence | neondb_owner
 public | hourly_store_metrics    | table    | neondb_owner
 public | stores                  | table    | neondb_owner
 public | stores_id_seq           | sequence | neondb_owner
 public | users                   | table    | neondb_owner
 public | users_id_seq            | sequence | neondb_owner
(10 rows)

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
    TABLE "stores" CONSTRAINT "stores_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT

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
Indexes:
    "stores_pkey" PRIMARY KEY, btree (id)
    "stores_brand_idx" btree (brand_key)
    "stores_brand_store_key_uniq" UNIQUE, btree (brand_key, store_key)
    "stores_owner_franchisee_idx" btree (owner_franchisee_id)
Foreign-key constraints:
    "stores_brand_key_fkey" FOREIGN KEY (brand_key) REFERENCES brands(brand_key) ON DELETE RESTRICT
    "stores_owner_franchisee_id_fkey" FOREIGN KEY (owner_franchisee_id) REFERENCES franchisees(id) ON DELETE RESTRICT
Referenced by:
    TABLE "franchisee_store_access" CONSTRAINT "franchisee_store_access_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE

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

neondb=> 