import { config as loadDotenv } from "dotenv";

loadDotenv({ quiet: true });
loadDotenv({ path: ".env.local", override: true, quiet: true });

function normalizeEnvName(value: unknown): string {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (text === "prod") return "production";
  if (text === "dev") return "development";
  return text || "development";
}

function parseOptionalBoolean(value: unknown): boolean | null {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(text)) return true;
  if (["0", "false", "no", "n", "off"].includes(text)) return false;
  return null;
}

const appEnv = normalizeEnvName(process.env.APP_ENV ?? process.env.NODE_ENV);
const explicitProduction = parseOptionalBoolean(process.env.APP_PRODUCTION);
const isProduction =
  explicitProduction ??
  (appEnv === "production" || process.env.NODE_ENV === "production");

export const env = {
  PORT: parseInt(process.env.PORT ?? "4000", 10),
  NODE_ENV: process.env.NODE_ENV ?? appEnv,
  APP_ENV: appEnv,
  IS_PRODUCTION: isProduction,
  COOKIE_NAME: process.env.COOKIE_NAME || "gcp_auth",
  COOKIE_SECURE: process.env.COOKIE_SECURE === "true",
  JWT_SECRET: process.env.JWT_SECRET || "dev_secret_change_me",
};

export function getOptionalBooleanEnv(name: string): boolean | null {
  return parseOptionalBoolean(process.env[name]);
}

export function defaultEnabledInProduction(name: string): boolean {
  return getOptionalBooleanEnv(name) ?? env.IS_PRODUCTION;
}
