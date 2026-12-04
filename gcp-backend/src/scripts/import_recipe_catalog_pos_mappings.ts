import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { loadEnvironment } from "../config/loadEnvironment";
import { assertCatalogImportEnvironment } from "../services/recipeCatalog/imports/importCatalog";
import {
  importPosMappings,
  inspectPosMappingsFile,
} from "../services/recipeCatalog/pos/importPosMappings";
import { applyPosMappingReviewCsv } from "../services/recipeCatalog/pos/posRecipeReviewTransform";
import { listCatalogPosRecipeMappings } from "../repositories/recipeCatalogPosMappings.repo";

export function parsePosMappingImportArgs(argv: string[]) {
  let artifactFile = "",
    reviewsFile: string | undefined,
    resultFile: string | undefined,
    stateFile: string | undefined,
    apply = false,
    reviewerUserId: number | undefined;
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (key === "--apply") apply = true;
    else if (key === "--dry-run") apply = false;
    else if (
      [
        "--artifact-file",
        "--reviewer-user-id",
        "--reviews-file",
        "--result-file",
        "--state-file",
      ].includes(key!)
    ) {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        throw new Error(`${key} requires a value`);
      if (key === "--artifact-file") artifactFile = path.resolve(value);
      else if (key === "--reviews-file") reviewsFile = path.resolve(value);
      else if (key === "--result-file") resultFile = path.resolve(value);
      else if (key === "--state-file") stateFile = path.resolve(value);
      else {
        if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
          throw new Error("Reviewer ID must be a positive integer");
        reviewerUserId = Number(value);
      }
    } else throw new Error(`Unknown POS mapping import argument ${key}`);
  }
  if (!artifactFile) throw new Error("--artifact-file is required");
  if (resultFile && [artifactFile, reviewsFile].includes(resultFile))
    throw new Error("Result file must not overwrite an input artifact");
  if (stateFile && [artifactFile, reviewsFile, resultFile].includes(stateFile))
    throw new Error(
      "State file must not overwrite an input or result artifact",
    );
  return {
    artifactFile,
    apply,
    reviewerUserId,
    reviewsFile,
    resultFile,
    stateFile,
  };
}

async function main() {
  const options = parsePosMappingImportArgs(process.argv.slice(2));
  const baseline = await inspectPosMappingsFile(options.artifactFile);
  const reviewed = options.reviewsFile
    ? applyPosMappingReviewCsv(
        baseline.artifact,
        await readFile(options.reviewsFile, "utf8"),
        { filename: options.reviewsFile },
      )
    : undefined;
  const inspected = reviewed
    ? {
        artifact: reviewed.artifact,
        artifactSha256: reviewed.csvSha256,
        catalogSha256: reviewed.catalogSha256,
      }
    : baseline;
  if (process.env.APP_ENV !== "staging")
    throw new Error("POS mapping imports require explicit APP_ENV=staging");
  loadEnvironment();
  assertCatalogImportEnvironment(process.env);
  const { pool } = await import("../config/db");
  try {
    const result = {
      ...(await importPosMappings(pool, inspected, options)),
      baselineArtifactSha256: baseline.artifactSha256,
      reviewSummary: reviewed?.summary ?? null,
    };
    if (options.stateFile) {
      const { brandKey, sourceSystem, storeId, sourceVersion } =
        inspected.artifact;
      const scope = { brandKey, sourceSystem, storeId, sourceVersion };
      const mappings = await listCatalogPosRecipeMappings(pool, scope);
      await writeFile(
        options.stateFile,
        JSON.stringify(
          {
            schemaVersion: 1,
            ...scope,
            exportedAt: new Date().toISOString(),
            mappings,
          },
          null,
          2,
        ) + "\n",
      );
    }
    if (options.resultFile)
      await writeFile(
        options.resultFile,
        JSON.stringify(result, null, 2) + "\n",
      );
    console.log(
      JSON.stringify(
        options.resultFile
          ? {
              ...Object.fromEntries(
                Object.entries(result).filter(([key]) => key !== "versions"),
              ),
              resultFile: options.resultFile,
              stateFile: options.stateFile,
            }
          : result,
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
      "[recipe-catalog:pos-mappings] failed:",
      error instanceof Error
        ? error.message
        : "Unknown POS mapping import failure",
    );
    process.exitCode = 1;
  });
