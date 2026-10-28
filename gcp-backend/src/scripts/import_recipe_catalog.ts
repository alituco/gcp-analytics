import path from "node:path";

import { loadEnvironment } from "../config/loadEnvironment";
import {
  assertCatalogImportEnvironment,
  importCatalog,
  validateCatalog,
} from "../services/recipeCatalog/imports/importCatalog";
import {
  readDunnCatalog,
  readMooyahCatalog,
} from "../services/recipeCatalog/imports/importSources";
import type { CatalogSnapshot } from "../services/recipeCatalog/imports/importTypes";

export function parseCatalogImportArgs(argv: string[]): {
  source: "both" | "mooyah" | "dunn";
  apply: boolean;
  recipesFile: string;
  ingredientsFile: string;
} {
  let source: "both" | "mooyah" | "dunn" = "both";
  let apply = false;
  let recipesFile = path.resolve(
    "../scratch/cogs/mooyah/Mooayh_recipe - EXPORT 9.29.26.xlsx",
  );
  let ingredientsFile = path.resolve(
    "../scratch/cogs/mooyah/INRG_MOOYAH. 10.01.26 EXPORT.xlsx",
  );
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--apply") apply = true;
    else if (argument === "--dry-run") apply = false;
    else if (argument === "--source") {
      const value = argv[++index];
      if (value !== "both" && value !== "mooyah" && value !== "dunn") {
        throw new Error("--source must be both, mooyah or dunn");
      }
      source = value;
    } else if (
      argument === "--recipes-file" ||
      argument === "--ingredients-file"
    ) {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        throw new Error(`${argument} requires a path`);
      if (argument === "--recipes-file") recipesFile = path.resolve(value);
      else ingredientsFile = path.resolve(value);
    } else throw new Error(`Unknown catalog import argument ${argument}`);
  }
  return { source, apply, recipesFile, ingredientsFile };
}

async function main(): Promise<void> {
  const options = parseCatalogImportArgs(process.argv.slice(2));
  const snapshots: CatalogSnapshot[] = [];
  if (options.source !== "dunn") {
    const snapshot = await readMooyahCatalog(
      options.recipesFile,
      options.ingredientsFile,
    );
    // File/reference validation occurs before any DB connection or writes.
    validateCatalog(snapshot);
    snapshots.push(snapshot);
  }
  if (options.apply || options.source !== "mooyah") {
    // Dunn is read from the same isolated staging child database as the target.
    if (process.env.APP_ENV !== "staging") {
      throw new Error(
        "Dunn source reads and all catalog writes require APP_ENV=staging",
      );
    }
    loadEnvironment();
    assertCatalogImportEnvironment(process.env);
    const { pool } = await import("../config/db");
    try {
      if (options.source !== "mooyah") {
        const client = await pool.connect();
        try {
          await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          const snapshot = await readDunnCatalog(client);
          validateCatalog(snapshot);
          snapshots.push(snapshot);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }
      // Both complete catalogs have passed reference/cycle checks before writing.
      const results = [];
      for (const snapshot of snapshots) {
        results.push(
          options.apply
            ? await importCatalog(pool, snapshot)
            : validateCatalog(snapshot),
        );
      }
      console.log(
        JSON.stringify(
          { mode: options.apply ? "apply" : "dry-run", results },
          null,
          2,
        ),
      );
    } finally {
      await pool.end();
    }
  } else {
    console.log(
      JSON.stringify(
        { mode: "dry-run", results: snapshots.map(validateCatalog) },
        null,
        2,
      ),
    );
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      "[recipe-catalog:import] failed:",
      error instanceof Error ? error.message : "Unknown import failure",
    );
    process.exitCode = 1;
  });
}
