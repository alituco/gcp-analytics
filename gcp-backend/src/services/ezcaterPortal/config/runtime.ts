import path from "node:path";
import { access, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { parse } from "dotenv";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export function portalEnvironment() {
  const value = process.env.APP_ENV || process.env.NODE_ENV || "development";
  return value === "prod" ? "production" : value;
}
export function portalEnabled() {
  return (
    ["staging", "production"].includes(portalEnvironment()) &&
    process.env.EZCATER_PORTAL_ENABLED === "true"
  );
}
export function requirePortalEnabled() {
  if (!portalEnabled()) throw new Error("ezCater feature is disabled.");
}
export function portalPageUrl(accountKey: string) {
  const base =
    process.env.EZCATER_PORTAL_PUBLIC_URL ||
    (portalEnvironment() === "staging" ? "http://localhost:3000" : "");
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol) ||
    (portalEnvironment() === "production" && url.protocol !== "https:")
  )
    throw new Error(
      "Configure EZCATER_PORTAL_PUBLIC_URL with the website origin.",
    );
  return new URL(
    "/admin/ezcater-connection?account=" + encodeURIComponent(accountKey),
    url,
  ).toString();
}
export function validateRuntimeConfiguration() {
  requirePortalEnabled();
  if (portalEnvironment() !== "production") return;
  for (const name of [
    "DATABASE_URL",
    "EZCATER_PORTAL_STATE_DIR",
    "EZCATER_PORTAL_CREDENTIALS_FILE",
    "EZCATER_BROWSER_HOST_URL",
    "EZCATER_BROWSER_HOST_TOKEN",
    "EZCATER_PORTAL_PUBLIC_URL",
  ]) {
    if (!process.env[name]?.trim())
      throw new Error("Missing ezCater setting: " + name);
  }
  for (const name of [
    "EZCATER_PORTAL_STATE_DIR",
    "EZCATER_PORTAL_CREDENTIALS_FILE",
  ]) {
    if (!path.isAbsolute(process.env[name]!))
      throw new Error(name + " must be an absolute persistent path.");
  }
  if (process.env.EZCATER_BROWSER_HOST_TOKEN!.length < 32)
    throw new Error("ezCater host token is too short.");
  const host = new URL(process.env.EZCATER_BROWSER_HOST_URL!);
  if (
    !["http:", "https:"].includes(host.protocol) ||
    host.username ||
    host.password ||
    host.pathname !== "/ezcater_browser_login"
  )
    throw new Error("Invalid ezCater host endpoint.");
  portalPageUrl("rusty_taco");
  if (process.env.EZCATER_FINANCIALS_UPLOAD_ENABLED !== "true")
    throw new Error("Production ezCater requires source uploads.");
  for (const name of [
    "EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID",
    "EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY",
  ]) {
    if (!process.env[name]?.trim())
      throw new Error("Missing ezCater setting: " + name);
  }
}
export async function validateWorkerRuntime() {
  validateRuntimeConfiguration();
  const { accountStorage, listPortalAccounts, getPortalAccount } =
    await import("./accounts");
  const credentials = parse(
    await readFile(
      process.env.EZCATER_PORTAL_CREDENTIALS_FILE ||
        "../scratch/ezcater_cred.env",
    ),
  );
  for (const { key } of listPortalAccounts()) {
    const account = getPortalAccount(key);
    for (const suffix of ["email", "password"])
      if (!credentials[account.credentialPrefix + "_" + suffix])
        throw new Error("Credentials missing for ezCater account " + key);
    await mkdir(accountStorage(key), { recursive: true, mode: 0o700 });
    await access(accountStorage(key), constants.R_OK | constants.W_OK);
  }
  await promisify(execFile)(
    process.env.EZCATER_PORTAL_PYTHON || "python3",
    ["-c", "import urllib.request, json, zipfile, decimal"],
    { timeout: 10000 },
  );
  const { pool } = await import("../../../config/db");
  await pool.query(
    "SELECT dry_run_schedule FROM public.ezcater_portal_settings LIMIT 0",
  );
  await pool.query(
    "SELECT net_earnings FROM public.ezcater_portal_order_earnings LIMIT 0",
  );
}
