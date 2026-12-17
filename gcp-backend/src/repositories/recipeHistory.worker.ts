import { parentPort } from "node:worker_threads";
import { pool } from "../config/db";
import { buildRecipeHistories } from "./recipeSnapshotStorage";

if (!parentPort) throw new Error("Recipe history requires a worker");

void buildRecipeHistories()
  .catch((error: unknown) => {
    if ((error as { code?: string }).code === "40001") {
      parentPort?.postMessage("superseded");
      return;
    }
    console.warn(
      "[recipe-prices] history refresh failed",
      (error as { code?: string }).code ?? "calculation failed",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
