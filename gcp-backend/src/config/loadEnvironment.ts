import { config as loadDotenv } from "dotenv";

let environmentLoaded = false;

function normalizedEnvironmentName(value: unknown): string {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (text === "prod") return "production";
  if (text === "dev") return "development";
  return text || "development";
}

function isEnabled(value: unknown): boolean {
  return ["1", "true", "yes", "y", "on"].includes(
    String(value ?? "")
      .trim()
      .toLowerCase(),
  );
}

function validateStagingEnvironment(): void {
  const requiredDatabaseKeys = ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"];
  const missingDatabaseKeys = requiredDatabaseKeys.filter(
    (key) => !String(process.env[key] ?? "").trim(),
  );
  if (missingDatabaseKeys.length > 0) {
    throw new Error(
      `Staging database configuration is incomplete: ${missingDatabaseKeys.join(", ")}`,
    );
  }

  if (isEnabled(process.env.APP_PRODUCTION)) {
    throw new Error("APP_PRODUCTION must be false when APP_ENV=staging");
  }

  const schedulerKeys = [
    "RUSTY_PLUM_SCHEDULER_ENABLED",
    "PLUM_INGESTION_SCHEDULER_ENABLED",
    "DUNN_DAILY_REPORT_SCHEDULER_ENABLED",
    "FRANCHISEE_INVOICE_SCHEDULER_ENABLED",
    "COGS_SYNC_SCHEDULER_ENABLED",
    "DUNN_HOT_COLD_SCHEDULER_ENABLED",
  ];
  const enabledSchedulers = schedulerKeys.filter((key) =>
    isEnabled(process.env[key]),
  );
  if (enabledSchedulers.length > 0) {
    throw new Error(
      `Schedulers must remain disabled in staging: ${enabledSchedulers.join(", ")}`,
    );
  }

  // Some schedulers default to enabled when their flag is absent. Make the
  // staging contract explicit after rejecting any attempted opt-in.
  for (const key of schedulerKeys) {
    process.env[key] = "false";
  }
}

export function loadEnvironment(): void {
  if (environmentLoaded) return;

  const appEnv = normalizedEnvironmentName(
    process.env.APP_ENV ?? process.env.NODE_ENV,
  );

  if (appEnv === "staging") {
    // Staging is intentionally isolated from .env. Loading the ordinary file
    // first can leave production-only values (including DATABASE_URL and
    // scheduler flags) in process.env when staging.env does not define them.
    loadDotenv({ path: "staging.env", override: true, quiet: true });
    process.env.APP_ENV = "staging";
    validateStagingEnvironment();
  } else {
    loadDotenv({ quiet: true });
    loadDotenv({ path: ".env.local", override: true, quiet: true });
  }

  environmentLoaded = true;
}
