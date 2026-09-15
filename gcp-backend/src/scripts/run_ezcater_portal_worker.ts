import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();
async function main() {
  const { runWorker } =
    await import("../services/ezcaterPortal/runner.service");
  const { pool } = await import("../config/db");
  try {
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
      : "ezCater staging worker stopped. Check configuration, migrations, and worker ownership.",
  );
  process.exitCode = 1;
});
