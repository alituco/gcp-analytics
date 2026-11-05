BEGIN;

CREATE TABLE IF NOT EXISTS public.dunn_item_sales_groups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_key text NOT NULL DEFAULT 'dunn_brothers'
    CHECK (brand_key = 'dunn_brothers'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  items jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 250),
  default_store_ids integer[] NOT NULL DEFAULT '{}',
  -- Actor snapshots survive account deletion or a later email change.
  created_by_user_id bigint NOT NULL,
  created_by_email text NOT NULL,
  updated_by_user_id bigint NOT NULL,
  updated_by_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS dunn_item_sales_groups_active_name_uq
  ON public.dunn_item_sales_groups (brand_key, lower(name))
  WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS public.dunn_item_sales_group_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id bigint NOT NULL REFERENCES public.dunn_item_sales_groups(id),
  version integer NOT NULL CHECK (version > 0),
  action text NOT NULL CHECK (action IN ('created', 'updated', 'archived')),
  actor_user_id bigint NOT NULL,
  actor_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'array'),
  before_snapshot jsonb,
  after_snapshot jsonb NOT NULL CHECK (jsonb_typeof(after_snapshot) = 'object'),
  UNIQUE (group_id, version)
);

CREATE INDEX IF NOT EXISTS dunn_item_sales_group_audit_group_cursor_idx
  ON public.dunn_item_sales_group_audit (group_id, id DESC);

CREATE OR REPLACE FUNCTION public.reject_dunn_item_sales_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'item sales group history is append-only'
    USING ERRCODE = '55000';
END
$$;

DROP TRIGGER IF EXISTS dunn_item_sales_group_audit_append_only
  ON public.dunn_item_sales_group_audit;
CREATE TRIGGER dunn_item_sales_group_audit_append_only
  BEFORE UPDATE OR DELETE ON public.dunn_item_sales_group_audit
  FOR EACH ROW EXECUTE FUNCTION public.reject_dunn_item_sales_audit_mutation();

DROP TRIGGER IF EXISTS dunn_item_sales_group_audit_no_truncate
  ON public.dunn_item_sales_group_audit;
CREATE TRIGGER dunn_item_sales_group_audit_no_truncate
  BEFORE TRUNCATE ON public.dunn_item_sales_group_audit
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_dunn_item_sales_audit_mutation();

COMMENT ON TABLE public.dunn_item_sales_groups IS
  'Shared Dunn item export lists. Any authorized standard Dunn analytics user can edit a list. Store defaults never grant access to sales.';
COMMENT ON TABLE public.dunn_item_sales_group_audit IS
  'Append-only group change history, written in the same transaction as the group change. Includes the authenticated actor and before/after snapshots.';

COMMIT;
