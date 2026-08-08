-- Consolidate the four Greenbriar Rusty Taco stores under one current owner.
--
-- This migration changes current ownership, access, and invoice configuration
-- only. Historical invoices, invoice lines, payments, and ledger entries keep
-- their original franchisee IDs so their audit history is not rewritten.

DO $migration$
DECLARE
  target_name constant text := 'Ormi Ploutou, LLC';
  target_store_keys constant text[] := ARRAY['3769', '3770', '3826', '3830'];
  old_names constant text[] := ARRAY[
    'Greenbriar Denton Restaurant, LLC',
    'Greenbriar Hurst Restaurant, LLC',
    'Greenbriar Preston Hollow Restaurant, LLC',
    'Greenbriar Ridglea Restaurant, LLC'
  ];
  target_franchisee_id bigint;
  target_name_matches integer;
  target_store_count integer;
  old_franchisee_count integer;
  affected_user_count integer;
  affected_active_viewer_count integer;
  target_user_count integer;
  target_active_viewer_count integer;
  invoice_settings_count integer;
  invoice_recipient_count integer;
  old_franchisee_ids bigint[];
  target_store_ids bigint[];
BEGIN
  -- Serialize retries of this data correction and lock the rows whose ownership
  -- is about to change.
  PERFORM pg_advisory_xact_lock(hashtext('0018_ormi_ploutou_consolidation'));

  SELECT count(*), array_agg(id ORDER BY id)
  INTO old_franchisee_count, old_franchisee_ids
  FROM public.franchisees
  WHERE name = ANY(old_names);

  IF old_franchisee_count <> 4 THEN
    RAISE EXCEPTION
      'Expected four Greenbriar franchisees, found %',
      old_franchisee_count;
  END IF;

  PERFORM id
  FROM public.stores
  WHERE brand_key = 'rusty_taco'
    AND store_key = ANY(target_store_keys)
  FOR UPDATE;

  SELECT count(*), array_agg(id ORDER BY id)
  INTO target_store_count, target_store_ids
  FROM public.stores
  WHERE brand_key = 'rusty_taco'
    AND store_key = ANY(target_store_keys);

  IF target_store_count <> 4 THEN
    RAISE EXCEPTION
      'Expected four target Rusty Taco stores, found %',
      target_store_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.stores s
    JOIN public.franchisees f ON f.id = s.owner_franchisee_id
    WHERE s.id = ANY(target_store_ids)
      AND f.name <> ALL(old_names)
      AND lower(btrim(f.name)) <> lower(target_name)
  ) THEN
    RAISE EXCEPTION
      'At least one target store has an unexpected current owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.stores s
    WHERE s.owner_franchisee_id = ANY(old_franchisee_ids)
      AND s.id <> ALL(target_store_ids)
  ) THEN
    RAISE EXCEPTION
      'A Greenbriar franchisee owns a store outside the approved target set';
  END IF;

  SELECT count(*), min(id)
  INTO target_name_matches, target_franchisee_id
  FROM public.franchisees
  WHERE lower(btrim(name)) = lower(target_name);

  IF target_name_matches > 1 THEN
    RAISE EXCEPTION
      'Multiple franchisees match the target name %',
      target_name;
  ELSIF target_name_matches = 0 THEN
    INSERT INTO public.franchisees (name, is_active)
    VALUES (target_name, true)
    RETURNING id INTO target_franchisee_id;
  ELSE
    UPDATE public.franchisees
    SET name = target_name,
        is_active = true,
        updated_at = now()
    WHERE id = target_franchisee_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.stores
    WHERE owner_franchisee_id = target_franchisee_id
      AND id <> ALL(target_store_ids)
  ) THEN
    RAISE EXCEPTION
      'The target franchisee already owns a store outside the approved set';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE is_active AND role = 'viewer')
  INTO affected_user_count, affected_active_viewer_count
  FROM public.users
  WHERE franchisee_id = ANY(old_franchisee_ids);

  SELECT
    count(*),
    count(*) FILTER (WHERE is_active AND role = 'viewer')
  INTO target_user_count, target_active_viewer_count
  FROM public.users
  WHERE franchisee_id = target_franchisee_id;

  IF NOT (
    (
      affected_user_count = 1
      AND affected_active_viewer_count = 1
      AND target_user_count = 0
    )
    OR (
      affected_user_count = 0
      AND target_user_count = 1
      AND target_active_viewer_count = 1
    )
  ) THEN
    RAISE EXCEPTION
      'Unexpected user scopes: old users %, old active viewers %, target users %, target active viewers %',
      affected_user_count,
      affected_active_viewer_count,
      target_user_count,
      target_active_viewer_count;
  END IF;

  SELECT count(*)
  INTO invoice_settings_count
  FROM public.franchisee_invoice_store_settings
  WHERE store_id = ANY(target_store_ids);

  SELECT count(*)
  INTO invoice_recipient_count
  FROM public.franchisee_invoice_store_recipients
  WHERE store_id = ANY(target_store_ids);

  IF invoice_settings_count <> 4 OR invoice_recipient_count <> 6 THEN
    RAISE EXCEPTION
      'Expected 4 invoice settings and 6 recipients; found % and %',
      invoice_settings_count,
      invoice_recipient_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.franchisee_store_access
    WHERE franchisee_id = ANY(old_franchisee_ids)
      AND store_id <> ALL(target_store_ids)
  ) THEN
    RAISE EXCEPTION
      'A Greenbriar franchisee has access outside the approved target set';
  END IF;

  UPDATE public.stores
  SET owner_franchisee_id = target_franchisee_id,
      updated_at = now()
  WHERE id = ANY(target_store_ids)
    AND owner_franchisee_id IS DISTINCT FROM target_franchisee_id;

  -- Moving the existing viewer to the consolidated owner gives that user all
  -- four stores through the normal owner-based authorization path.
  UPDATE public.users
  SET franchisee_id = target_franchisee_id,
      updated_at = now()
  WHERE franchisee_id = ANY(old_franchisee_ids);

  -- Preserve the existing explicit grants under the consolidated owner and
  -- remove stale grants from the retired franchisees. Ownership alone grants
  -- access, but keeping these rows maintains the database's current pattern.
  INSERT INTO public.franchisee_store_access (
    franchisee_id,
    store_id,
    access_role,
    created_by_user_id,
    created_at,
    expires_at
  )
  SELECT
    target_franchisee_id,
    access.store_id,
    access.access_role,
    access.created_by_user_id,
    access.created_at,
    access.expires_at
  FROM public.franchisee_store_access access
  WHERE access.franchisee_id = ANY(old_franchisee_ids)
    AND access.store_id = ANY(target_store_ids)
  ON CONFLICT (franchisee_id, store_id) DO UPDATE
  SET access_role = EXCLUDED.access_role,
      expires_at = EXCLUDED.expires_at;

  DELETE FROM public.franchisee_store_access
  WHERE franchisee_id = ANY(old_franchisee_ids)
    AND store_id = ANY(target_store_ids);

  -- Keep operational invoice configuration aligned with current ownership.
  -- Historical invoice and ledger tables are intentionally not updated.
  UPDATE public.franchisee_invoice_store_settings
  SET franchisee_id = target_franchisee_id,
      updated_at = now()
  WHERE store_id = ANY(target_store_ids)
    AND franchisee_id IS DISTINCT FROM target_franchisee_id;

  UPDATE public.franchisee_invoice_store_recipients
  SET franchisee_id = target_franchisee_id,
      updated_at = now()
  WHERE store_id = ANY(target_store_ids)
    AND franchisee_id IS DISTINCT FROM target_franchisee_id;

  -- The old entities remain addressable by historical financial records, but
  -- are no longer active owners or login scopes.
  UPDATE public.franchisees f
  SET is_active = false,
      updated_at = now()
  WHERE f.id = ANY(old_franchisee_ids)
    AND NOT EXISTS (
      SELECT 1 FROM public.stores s WHERE s.owner_franchisee_id = f.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.users u WHERE u.franchisee_id = f.id
    );

  IF (
    SELECT count(DISTINCT owner_franchisee_id)
    FROM public.stores
    WHERE id = ANY(target_store_ids)
  ) <> 1 THEN
    RAISE EXCEPTION 'Target stores were not consolidated to one owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.franchisee_invoice_store_settings
    WHERE store_id = ANY(target_store_ids)
      AND franchisee_id <> target_franchisee_id
  ) OR EXISTS (
    SELECT 1
    FROM public.franchisee_invoice_store_recipients
    WHERE store_id = ANY(target_store_ids)
      AND franchisee_id <> target_franchisee_id
  ) THEN
    RAISE EXCEPTION 'Current invoice configuration was not fully consolidated';
  END IF;

  IF (
    SELECT count(*)
    FROM public.franchisee_store_access
    WHERE franchisee_id = target_franchisee_id
      AND store_id = ANY(target_store_ids)
  ) <> 4 OR EXISTS (
    SELECT 1
    FROM public.franchisee_store_access
    WHERE franchisee_id = ANY(old_franchisee_ids)
  ) THEN
    RAISE EXCEPTION 'Explicit store access was not fully consolidated';
  END IF;
END
$migration$;
