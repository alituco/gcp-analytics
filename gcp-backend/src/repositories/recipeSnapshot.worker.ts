import { parentPort, workerData } from "node:worker_threads";
import { pool } from "../config/db";
import {
  buildRecipeHistories,
  buildRecipeFlags,
  flagsVersion,
  historyVersion,
} from "./recipeSnapshotStorage";

if (
  !parentPort ||
  (workerData !== historyVersion && workerData !== flagsVersion)
)
  throw new Error("Invalid recipe snapshot worker");
const build =
  workerData === flagsVersion ? buildRecipeFlags : buildRecipeHistories;

void build()
  .catch((error: unknown) => {
    if ((error as { code?: string }).code === "40001") {
      parentPort?.postMessage("superseded");
      return;
    }
    console.warn(
      "[recipe-prices] refresh failed",
      workerData,
      (error as { code?: string }).code ?? "calculation failed",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
