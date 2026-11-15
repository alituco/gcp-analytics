import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import bcrypt from "bcryptjs";
import pg from "pg";
import { createMigrationHandler, TEST_TARGET } from "./migration.mjs";

let secrets;

export const handler = createMigrationHandler({
  env: process.env,
  async getSecret(config, abortSignal) {
    secrets ??= new SecretsManagerClient({
      region: TEST_TARGET.region,
      maxAttempts: 1,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 400,
        requestTimeout: 900,
      }),
    });
    const result = await secrets.send(
      new GetSecretValueCommand({
        SecretId: config.secretArn,
        VersionStage: "AWSCURRENT",
      }),
      { abortSignal },
    );
    return result.SecretString;
  },
  createPool: (config) => new pg.Pool(config),
  comparePassword: (password, hash) => bcrypt.compare(password, hash),
});
