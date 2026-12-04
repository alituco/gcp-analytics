import path from "node:path";
import { loadEnvironment } from "../config/loadEnvironment";
import { assertCatalogImportEnvironment } from "../services/recipeCatalog/imports/importCatalog";
import {
  assertPurchaseHistoryYear,
  importPurchaseHistory,
  inspectPurchaseHistory,
  type PurchaseProduct,
} from "../services/recipeCatalog/imports/importPurchaseHistory";

export function parsePurchaseHistoryArgs(argv: string[]) {
  let sourceFile = "",
    apply = false,
    year = 2025;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--apply") apply = true;
    else if (argv[index] === "--dry-run") apply = false;
    else if (argv[index] === "--source-file") {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        throw new Error("--source-file requires a CSV path");
      sourceFile = path.resolve(value);
    } else if (argv[index] === "--year") {
      const value = argv[++index];
      if (!value || !/^\d{4}$/.test(value))
        throw new Error("--year requires a four-digit year from 2000 to 2100");
      year = Number(value);
      assertPurchaseHistoryYear(year);
    } else throw new Error(`Unknown purchase import argument ${argv[index]}`);
  }
  if (!sourceFile) throw new Error("--source-file is required");
  return { sourceFile, apply, year };
}

async function main() {
  const options = parsePurchaseHistoryArgs(process.argv.slice(2));
  if (process.env.APP_ENV !== "staging")
    throw new Error("Purchase imports require explicit APP_ENV=staging");
  loadEnvironment();
  assertCatalogImportEnvironment(process.env);
  const { pool } = await import("../config/db");
  try {
    const { rows } = await pool.query<PurchaseProduct>(
      "SELECT id,supplier,sku,name,pack FROM recipe_catalog.products WHERE brand_key='mooyah' ORDER BY id",
    );
    const inspection = await inspectPurchaseHistory(
      options.sourceFile,
      rows,
      options.year,
    );
    console.log(
      JSON.stringify(
        {
          mode: options.apply ? "apply" : "dry-run",
          result: await importPurchaseHistory(pool, inspection, options.apply),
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
      "[recipe-catalog:purchase-history]",
      error instanceof Error ? error.message : "Import failed",
    );
    process.exitCode = 1;
  });
