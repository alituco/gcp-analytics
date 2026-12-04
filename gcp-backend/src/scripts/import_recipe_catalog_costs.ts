import path from "node:path";
import { loadEnvironment } from "../config/loadEnvironment";
import { assertCatalogImportEnvironment } from "../services/recipeCatalog/imports/importCatalog";
import {
  importCosts,
  inspectCostsFile,
} from "../services/recipeCatalog/imports/importCosts";

export function parseCostImportArgs(argv: string[]): {
  costsFile: string;
  apply: boolean;
} {
  let costsFile = "",
    apply = false;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--apply") apply = true;
    else if (argv[index] === "--dry-run") apply = false;
    else if (argv[index] === "--costs-file") {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        throw new Error("--costs-file requires a path");
      costsFile = path.resolve(value);
    } else throw new Error(`Unknown cost import argument ${argv[index]}`);
  }
  if (!costsFile) throw new Error("--costs-file is required");
  return { costsFile, apply };
}
async function main(): Promise<void> {
  const options = parseCostImportArgs(process.argv.slice(2)),
    inspection = await inspectCostsFile(options.costsFile);
  if (process.env.APP_ENV !== "staging")
    throw new Error("Cost imports require explicit APP_ENV=staging");
  loadEnvironment();
  assertCatalogImportEnvironment(process.env);
  const { pool } = await import("../config/db");
  try {
    console.log(
      JSON.stringify(
        {
          mode: options.apply ? "apply" : "dry-run",
          result: await importCosts(pool, inspection, { apply: options.apply }),
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      "[recipe-catalog:costs] failed:",
      error instanceof Error ? error.message : "Unknown cost import failure",
    );
    process.exitCode = 1;
  });
