import path from "node:path";
import { writeFile } from "node:fs/promises";
import { loadEnvironment } from "../config/loadEnvironment";
import { assertCatalogImportEnvironment } from "../services/recipeCatalog/imports/importCatalog";
import {
  importPosReceipts,
  inspectPosReceiptsFile,
} from "../services/recipeCatalog/pos/importPosReceipts";

export function parsePosReceiptImportArgs(argv: string[]) {
  let artifactFile = "",
    sourceRoot = "",
    resultFile: string | undefined,
    apply = false;
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--apply") apply = true;
    else if (key === "--dry-run") apply = false;
    else if (
      ["--artifact-file", "--source-root", "--result-file"].includes(key!)
    ) {
      const value = argv[++i];
      if (!value || value.startsWith("--"))
        throw new Error(`${key} requires a value`);
      if (key === "--artifact-file") artifactFile = path.resolve(value);
      else if (key === "--source-root") sourceRoot = path.resolve(value);
      else resultFile = path.resolve(value);
    } else throw new Error(`Unknown receipt import argument ${key}`);
  }
  if (!artifactFile || !sourceRoot)
    throw new Error("--artifact-file and --source-root are required");
  if (resultFile === artifactFile)
    throw new Error("Result file must not overwrite the receipt artifact");
  return { artifactFile, sourceRoot, resultFile, apply };
}
async function main() {
  const options = parsePosReceiptImportArgs(process.argv.slice(2));
  if (process.env.APP_ENV !== "staging")
    throw new Error("Receipt imports require explicit APP_ENV=staging");
  const inspected = await inspectPosReceiptsFile(options.artifactFile, {
    sourceRoot: options.sourceRoot,
  });
  if (
    options.resultFile &&
    inspected.artifact.sourceFiles.some(
      (source) =>
        path.resolve(options.sourceRoot, source.filename) ===
        options.resultFile,
    )
  )
    throw new Error(
      "Result file must not overwrite an original receipt source",
    );
  loadEnvironment();
  assertCatalogImportEnvironment(process.env);
  const { pool } = await import("../config/db");
  try {
    const result = {
      ...(await importPosReceipts(pool, inspected, options)),
      sourceVersion: inspected.artifact.sourceVersion,
      receiptVersion: inspected.artifact.receiptVersion,
      artifactSha256: inspected.artifactSha256,
      reconciliation: inspected.artifact.reconciliation,
    };
    if (options.resultFile)
      await writeFile(
        options.resultFile,
        JSON.stringify(result, null, 2) + "\n",
      );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      "[recipe-catalog:pos-receipts] failed:",
      error instanceof Error ? error.message : "Unknown receipt import failure",
    );
    process.exitCode = 1;
  });
