import { createRequire } from "node:module";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  restoreRecovery,
  verifyRestoredRecovery,
} from "./recipe_catalog_recovery";

/** Optional isolated PostgreSQL WASM replay; PGlite is installed outside the repo. */
async function main() {
  const [backupArg, toolsArg, resultArg] = process.argv.slice(2);
  if (!backupArg || !toolsArg || !resultArg)
    throw new Error(
      "Usage: verify_recipe_catalog_recovery.ts BACKUP_DIR PGLITE_INSTALL_DIR RESULT_JSON",
    );
  const directory = path.resolve(backupArg);
  const requireTools = createRequire(
    path.join(path.resolve(toolsArg), "package.json"),
  );
  const { PGlite } = requireTools("@electric-sql/pglite");
  // A fresh private filesystem database avoids retaining large receipts in RAM.
  // These public fixtures cannot authenticate anywhere.
  const isolatedDirectory = await mkdtemp(
    path.join(os.tmpdir(), "recipe-catalog-restore-"),
  );
  await chmod(isolatedDirectory, 0o700);
  const db = new PGlite(isolatedDirectory);
  try {
    await db.exec(
      "CREATE TABLE public.brands (brand_key text PRIMARY KEY); CREATE TABLE public.users (id integer PRIMARY KEY,email text NOT NULL,is_active boolean NOT NULL DEFAULT false)",
    );
    const brands = JSON.parse(
      await readFile(path.join(directory, "brands.json"), "utf8"),
    );
    for (const brand of brands)
      await db.query("INSERT INTO public.brands(brand_key) VALUES ($1)", [
        brand.brand_key,
      ]);
    const actors = JSON.parse(
      await readFile(path.join(directory, "actors.json"), "utf8"),
    );
    for (const actor of actors)
      await db.query(
        "INSERT INTO public.users(id,email,is_active) VALUES ($1,$2,false)",
        [actor.source_user_id, actor.email],
      );
    console.log(
      "Replaying all migrations and tables into isolated PGlite PostgreSQL",
    );
    const manifest = await restoreRecovery(directory, db, (sql: string) =>
      db.exec(sql),
    );
    const verification = await verifyRestoredRecovery(
      directory,
      db,
      (sql: string) => db.exec(sql),
    );
    const checks = {
      productReviewDecisionCounts: (
        await db.query(
          "SELECT decision,count(*)::text AS count FROM recipe_catalog.product_match_reviews GROUP BY decision ORDER BY decision",
        )
      ).rows,
      productReviewHistoryDecisionCounts: (
        await db.query(
          "SELECT decision,count(*)::text AS count FROM recipe_catalog.product_match_review_history GROUP BY decision ORDER BY decision",
        )
      ).rows,
      posDecisionCounts: (
        await db.query(
          "SELECT decision,count(*)::text AS count FROM recipe_catalog.pos_recipe_mappings GROUP BY decision ORDER BY decision",
        )
      ).rows,
      foreignKeyCount: (
        await db.query(
          "SELECT count(*)::text AS count FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='recipe_catalog' AND c.contype='f'",
        )
      ).rows[0].count,
      triggerCount: (
        await db.query(
          "SELECT count(*)::text AS count FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='recipe_catalog' AND NOT t.tgisinternal",
        )
      ).rows[0].count,
    };
    const sourceMetadata = JSON.parse(
      await readFile(path.join(directory, "schema-metadata.json"), "utf8"),
    );
    if (
      Number(checks.foreignKeyCount) !==
        sourceMetadata.constraints.filter(
          (constraint: { contype: string }) => constraint.contype === "f",
        ).length ||
      Number(checks.triggerCount) !== sourceMetadata.triggers.length
    )
      throw new Error(
        "Restored foreign-key or trigger counts differ from the source schema",
      );
    const result = {
      engine: "PGlite isolated PostgreSQL WASM",
      engineVersion: (await db.query("SELECT version() AS version")).rows[0]
        .version,
      sourceCreatedAt: manifest.createdAt,
      ...verification,
      checks,
      publicFixtures:
        "Only source actor id/email and brand keys; actors disabled, no passwords or hashes; no external DB connections",
    };
    await mkdir(path.dirname(path.resolve(resultArg)), { recursive: true });
    await writeFile(
      path.resolve(resultArg),
      JSON.stringify(result, null, 2) + "\n",
    );
    console.log(
      `Full replay verified: ${manifest.tables.length} tables; ${manifest.totalRows} exact rows; all checksums match`,
    );
  } finally {
    await db.close();
    await rm(isolatedDirectory, { recursive: true, force: true });
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Restore verification failed",
    );
    process.exitCode = 1;
  });
