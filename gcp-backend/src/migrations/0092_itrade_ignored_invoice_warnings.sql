CREATE TABLE recipe_catalog.itrade_ignored_invoice_warnings (
  import_id uuid NOT NULL REFERENCES recipe_catalog.purchase_imports(id) ON DELETE CASCADE,
  format_key text NOT NULL CHECK (format_key ~ '^[0-9a-f]{32}$'),
  ignored_by integer NOT NULL REFERENCES public.users(id),
  ignored_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (import_id, format_key)
);
