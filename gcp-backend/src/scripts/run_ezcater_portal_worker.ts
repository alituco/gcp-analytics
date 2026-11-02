import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();
// Allows cost/idle checks to distinguish scraper SQL from other application work.
process.env.PGAPPNAME = "ezcater-portal-worker";
async function main() {
  const { runWorker } =
    await import("../services/ezcaterPortal/jobs/scrapeWorker.service");
  const { pool } = await import("../config/db");
  try {
    const { validateWorkerRuntime } =
      await import("../services/ezcaterPortal/config/runtime");
    await validateWorkerRuntime();
    await runWorker({ once: process.argv.includes("--once") });
  } finally {
    await pool.end();
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error &&
      error.message === "Another ezCater worker is already running."
      ? error.message
      : "ezCater worker stopped. Check configuration, migrations, and worker ownership.",
  );
  process.exitCode = 1;
});
