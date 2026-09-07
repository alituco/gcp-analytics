import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0040_dunn_store_drive_through.sql"),
  "utf8",
);

test("Dunn drive-through migration adds a dedicated typed profile field", () => {
  assert.match(
    migration,
    /ALTER TABLE public\.store_site_profile\s+ADD COLUMN IF NOT EXISTS has_drive_through boolean/,
  );
  assert.doesNotMatch(migration, /service_bar_model\s*=/);
});

test("Dunn drive-through backfill is active-store-only and classifies missing mentions as No", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(migration, /store\.brand_key = 'dunn_brothers'/);
  assert.match(migration, /store\.is_active = true/);
  assert.match(
    migration,
    /COALESCE\(profile\.notes, ''\) ~\* 'drive\[\[:space:\]-\]\*\(thru\|through\)'/,
  );
  assert.doesNotMatch(migration, /INSERT INTO public\.stores/);
});

test("Dunn drive-through backfill is fill-only and auditable", () => {
  assert.match(
    migration,
    /WHERE store_site_profile\.has_drive_through IS NULL/,
  );
  assert.match(migration, /lower\(email\) = 'alialtaraif@gmail\.com'/);
  assert.match(migration, /updated_by_user_id = COALESCE/);
});
