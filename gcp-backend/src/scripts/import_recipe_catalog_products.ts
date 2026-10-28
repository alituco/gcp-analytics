import path from "node:path";

import { loadEnvironment } from "../config/loadEnvironment";
import { assertCatalogImportEnvironment } from "../services/recipeCatalog/imports/importCatalog";
import {
  importProductLinks,
  inspectProductLinksFile,
} from "../services/recipeCatalog/imports/importProducts";

export function parseProductImportArgs(argv: string[]): {
  linksFile: string;
  apply: boolean;
} {
  let linksFile = "";
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--apply") apply = true;
    else if (argv[index] === "--dry-run") apply = false;
    else if (argv[index] === "--links-file") {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        throw new Error("--links-file requires a path");
      linksFile = path.resolve(value);
    } else throw new Error(`Unknown product import argument ${argv[index]}`);
  }
  if (!linksFile) throw new Error("--links-file is required");
  return { linksFile, apply };
}

async function main(): Promise<void> {
  const options = parseProductImportArgs(process.argv.slice(2));
  const inspection = await inspectProductLinksFile(options.linksFile);
  if (process.env.APP_ENV !== "staging")
    throw new Error("Product imports require explicit APP_ENV=staging");
  loadEnvironment();
  assertCatalogImportEnvironment(process.env);
  const { pool } = await import("../config/db");
  try {
    const result = await importProductLinks(pool, inspection, {
      apply: options.apply,
    });
    console.log(
      JSON.stringify(
        { mode: options.apply ? "apply" : "dry-run", result },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      "[recipe-catalog:products] failed:",
      error instanceof Error ? error.message : "Unknown product import failure",
    );
    process.exitCode = 1;
  });
}
