# Database recovery snapshot — 2026-10-28

The expiring staging database was read in one `REPEATABLE READ READ ONLY`
transaction. The complete private backup contains **every row in all 22
`recipe_catalog` tables**, including historical imports and superseded snapshots,
recipe definitions/components, product links, cost runs/lines, all purchase years,
product review decisions/history, access grants, POS mapping decisions/history,
and normalized receipt groups/choices. Nothing was written to staging or production.

This directory commits the complete backup manifest and the small human-review
tables as readable JSONL, plus actor ID/email/access metadata. The larger tables,
raw imported observations, and receipt rows stay in the private recovery archive.
The sibling `decisions/` directory preserves additional source decision evidence.
Versioned runtime rules remain in `src/services/recipeCatalog/rules/` and are
preserved by the Git commit as well.

The full archive is stored outside the expiring database at
`scratch/recipe-catalog-recovery/2026-10-28/` locally and is attached to the
repository's private recovery release. See `archive.json` here for the artifact
filename/checksum, and the PR description for the private release link. The local
full backup directories use mode `0700` and files use `0600`.

No `public.users` password hashes, tokens, passwords, connection strings, or
credentials are exported. `actors.json` contains only source user ID, email,
role, active status, and franchisee ID for people referenced by grants/reviews.
Original external XLSX/CSV/receipt files are not part of the database archive;
all imported database snapshots, provenance, and raw JSON fields are included.

## Create another backup

From `gcp-backend/`, choose a new directory; existing files are never overwritten:

```sh
APP_ENV=staging node --import tsx src/scripts/recipe_catalog_recovery.ts export \
  ../scratch/recipe-catalog-recovery/NEW-SNAPSHOT \
  data/recipeCatalog/recovery/NEW-SNAPSHOT/database
node --import tsx src/scripts/recipe_catalog_recovery.ts verify \
  ../scratch/recipe-catalog-recovery/NEW-SNAPSHOT
```

The export discovers every table rather than maintaining a handpicked list.
Per-table row counts, SHA-256 of exact uncompressed JSONL bytes, SHA-256 of gzip
bytes, byte sizes, migration checksums, schema metadata, and the foreign-key
restore order are recorded in `manifest.json`. `manifest.sha256` protects that
manifest in the full archive. Rows use PostgreSQL `to_jsonb(row)::text`, avoiding
JavaScript numeric conversion; dates/timestamps use UTC and ISO format.

## Verify and restore after staging expires

1. Download the private archive, check its SHA-256 against `archive.json`, and
   extract it into a restricted local directory. The archive is self-contained;
   it does not need staging or the original source workbooks.
2. Run the `verify` command above against the extracted backup. It verifies all
   compressed hashes, every decompressed row/count/hash, migrations, and schema
   metadata before any restore.
3. Use a **fresh isolated local PostgreSQL database** with no `recipe_catalog`
   schema. Existing production/staging schemas are never restore targets for
   this tool. Provision the referenced `public.brands` keys and the public actor
   identities first. `actors.json` maps source IDs to emails. Preserve IDs only
   in an isolated recovery database, with disabled accounts and unusable/no
   passwords. For eventual production promotion, explicitly map identities by
   email and review every `reviewed_by`, `granted_by`, and `user_id` reference;
   never attach staged numeric IDs blindly to production users. Recreate login
   credentials separately. The tool rejects an actor ID whose email differs.
4. Run:

   ```sh
   RECIPE_RECOVERY_LOCAL_DATABASE_URL='postgresql://LOCAL_USER@127.0.0.1/EMPTY_RECOVERY_DB' \
     node --import tsx src/scripts/recipe_catalog_recovery.ts restore-local EXTRACTED_BACKUP
   ```

   The CLI rejects non-local hosts and an existing recipe schema. It applies all
   eight archived migrations (0057–0064), restores in foreign-key order, restores
   sequence positions, verifies counts, and hashes every restored row against
   the source. All foreign keys, checks, unique constraints, and immutable history
   triggers remain enabled during the replay. Data loading is transactional;
   discard the isolated database if a restore fails after schema creation.

`restore-verification.json` records a full offline replay into isolated PGlite
(PostgreSQL compiled to WASM): all migrations, tables, foreign keys, triggers,
row counts, and exact row hashes. It uses only disabled identity/brand fixtures
with no passwords. To repeat that check without a PostgreSQL server, install the
optional engine outside the repository dependencies and run:

```sh
npm install --prefix ../scratch/recipe-catalog-recovery/restore-tools \
  --no-audit --no-fund @electric-sql/pglite
node --import tsx src/scripts/verify_recipe_catalog_recovery.ts \
  EXTRACTED_BACKUP ../scratch/recipe-catalog-recovery/restore-tools RESULT_JSON
```

This is recovery material, not an automated production deployment or promotion.
