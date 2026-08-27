import { Pool, type PoolConfig } from "pg";

import { loadEnvironment } from "./loadEnvironment";

loadEnvironment();

function stagingPoolConfig(): PoolConfig {
  const required = (name: string): string => {
    const value = String(process.env[name] ?? "").trim();
    if (!value)
      throw new Error(`Missing required staging database setting ${name}`);
    return value;
  };

  return {
    host: required("PGHOST"),
    database: required("PGDATABASE"),
    user: required("PGUSER"),
    password: required("PGPASSWORD"),
    port: Number.parseInt(process.env.PGPORT ?? "5432", 10),
    ssl: { rejectUnauthorized: false },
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
