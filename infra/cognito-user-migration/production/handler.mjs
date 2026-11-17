import bcrypt from "bcryptjs";
import pg from "pg";
import { createMigrationHandler } from "../src/migration.mjs";
import { createAdmissionHandler } from "../src/admission.mjs";

export const PRODUCTION_TARGET = Object.freeze({
  account: "377790490017",
  region: "us-west-2",
  functionName: "dashboard360-prod-user-migration",
  poolId: "us-west-2_gEYt69TxW",
  clientId: "2u1d1eoq1ek8bq4tcaj6f17fr",
  databaseHost: "ep-patient-haze-ad4bd8tz.c-2.us-east-1.aws.neon.tech",
  databaseName: "neondb",
  databaseUser: "dashboard360_cognito_migration_prod",
});
const target = PRODUCTION_TARGET;
const arn = `arn:aws:lambda:${target.region}:${target.account}:function:${target.functionName}`;

function configuration(env, context) {
  const invokedArn = context.invokedFunctionArn;
  const exactFunction =
    invokedArn === arn ||
    (typeof invokedArn === "string" &&
      invokedArn.startsWith(arn + ":") &&
      /^(?:[A-Za-z0-9_-]{1,128}|\$LATEST)$/.test(
        invokedArn.slice(arn.length + 1),
      ));
  if (
    !exactFunction ||
    env.AWS_LAMBDA_FUNCTION_NAME !== target.functionName ||
    env.AWS_REGION !== target.region ||
    env.COGNITO_USER_POOL_ID !== target.poolId ||
    env.COGNITO_CLIENT_ID !== target.clientId ||
    env.EXPECTED_DATABASE_HOST !== target.databaseHost ||
    env.ACCESS_ENROLLMENT_PREVIEW !== undefined ||
    env.ACCESS_ENROLLMENT_DATABASE_TARGET !== undefined ||
    env.MIGRATION_DATABASE_SECRET_ARN !== undefined ||
    typeof env.MIGRATION_DATABASE_URL !== "string" ||
    !env.MIGRATION_DATABASE_URL ||
    env.MIGRATION_DATABASE_URL.length > 8192
  )
    throw new Error("Invalid production trigger configuration");
  return {
    ...target,
    issuer: `https://cognito-idp.${target.region}.amazonaws.com/${target.poolId}`,
    databaseUrl: env.MIGRATION_DATABASE_URL,
    credentialStore: "lambda-environment",
  };
}

export function createProductionHandler({
  env = process.env,
  createPool = (options) => new pg.Pool(options),
  comparePassword = (password, hash) => bcrypt.compare(password, hash),
} = {}) {
  const dependencies = {
    env,
    configure: configuration,
    createPool,
    comparePassword,
  };
  const migrate = createMigrationHandler(dependencies);
  const admit = createAdmissionHandler(dependencies);
  return (event, context) =>
    typeof event?.triggerSource === "string" &&
    event.triggerSource.startsWith("PreSignUp_")
      ? admit(event, context ?? {})
      : migrate(event, context ?? {});
}

export const handler = createProductionHandler();
