/** Operator-only CLI. The website never needs Cognito administrator IAM access. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import "../config/env";
import { pool } from "../config/db";
import { getCognitoConfig } from "../services/auth/cognito/config";
import { CognitoAuthRepository } from "../repositories/cognitoAuth.repo";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? "") : "";
}

async function main() {
  const config = getCognitoConfig();
  if (!config)
    throw new Error(
      "Enable hybrid or cognito mode in the selected environment first",
    );
  const userId = Number(arg("--user-id"));
  const username = arg("--username");
  const expectedHost = arg("--expected-db-host");
  const expectedPool = arg("--expected-pool-id");
  const actualHost =
    process.env.APP_ENV === "staging"
      ? process.env.PGHOST
      : new URL(process.env.DATABASE_URL ?? "").hostname;
  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    !username ||
    !expectedHost ||
    expectedHost !== actualHost ||
    expectedPool !== config.poolId
  ) {
    throw new Error(
      "Usage: auth:provision -- --user-id ID --username EMAIL --expected-db-host HOST --expected-pool-id POOL [--profile dev] [--apply]. Host and pool must exactly match the loaded configuration.",
    );
  }
  const { rows } = await pool.query(
    "SELECT id,email,role,is_active,auth_policy FROM public.users WHERE id=$1",
    [userId],
  );
  const user = rows[0];
  if (!user?.is_active)
    throw new Error("An existing active local account is required");
  let remote: {
    Enabled?: boolean;
    UserStatus?: string;
    UserAttributes?: { Name: string; Value: string }[];
  };
  try {
    const { stdout } = await promisify(execFile)(
      "aws",
      [
        "cognito-idp",
        "admin-get-user",
        "--region",
        config.region,
        "--user-pool-id",
        config.poolId,
        "--username",
        username,
        "--profile",
        arg("--profile") || "dev",
        "--output",
        "json",
        "--no-cli-pager",
      ],
      { timeout: 30_000, maxBuffer: 1024 * 1024 },
    );
    remote = JSON.parse(stdout);
  } catch {
    throw new Error(
      "Unable to verify Cognito account. Check the AWS operator login, pool and username.",
    );
  }
  const attributes = Object.fromEntries(
    (remote.UserAttributes ?? []).map((a) => [a.Name, a.Value]),
  );
  if (
    !remote.Enabled ||
    !["CONFIRMED", "FORCE_CHANGE_PASSWORD"].includes(remote.UserStatus ?? "") ||
    attributes.email_verified !== "true" ||
    !attributes.sub ||
    attributes.identities ||
    attributes.email?.trim().toLowerCase() !== user.email.trim().toLowerCase()
  ) {
    throw new Error(
      "Cognito account must be an enabled native user with verified email matching the approved local account",
    );
  }
  if (!process.argv.includes("--apply")) {
    console.log(
      `Ready to map local user ${user.id} (${user.role}) to verified native identity in ${config.poolId}. Add --apply to enable Cognito for this account.`,
    );
    return;
  }
  await new CognitoAuthRepository(pool).provisionNativeIdentity({
    userId,
    issuer: config.issuer,
    subject: attributes.sub,
    email: attributes.email,
  });
  console.log(
    `Mapped local user ${user.id} to Cognito. Existing role and grants preserved; legacy authentication disabled for this account.`,
  );
}

main()
  .catch((error) => {
    // Errors from SQL/AWS must not expose connection strings or token material.
    console.error(
      error instanceof Error && !("code" in error)
        ? error.message
        : "Provisioning failed; no credentials were logged.",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
