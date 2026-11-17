import { Pool, type PoolConfig } from "pg";

import { loadEnvironment } from "./loadEnvironment";

loadEnvironment();

export function stagingPoolConfig(
  settings: NodeJS.ProcessEnv = process.env,
): PoolConfig {
  const required = (name: string): string => {
    const value = String(settings[name] ?? "").trim();
    if (!value)
      throw new Error(`Missing required staging database setting ${name}`);
    return value;
  };

  return {
    host: required("PGHOST"),
    database: required("PGDATABASE"),
    user: required("PGUSER"),
    password: required("PGPASSWORD"),
    port: Number.parseInt(settings.PGPORT ?? "5432", 10),
    ssl: { rejectUnauthorized: settings.PGSSLMODE === "verify-full" },
    max: 5,
  };
}

function poolConfig(): PoolConfig {
  if (process.env.APP_ENV === "staging") return stagingPoolConfig();
  return {
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
  };
}

export const pool = new Pool(poolConfig());
