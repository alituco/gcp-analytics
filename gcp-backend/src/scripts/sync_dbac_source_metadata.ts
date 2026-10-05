import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parse as parseDotenv } from "dotenv";
import { Client, type ClientConfig } from "pg";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import {
  DBAC_BUCKET,
  MAX_COMPRESSED_OBJECT_BYTES,
  MetadataSyncError,
  syncSourceMetadata,
  validateRawKey,
} from "../services/dbacMetadata/sourceMetadata";

export type MetadataCliOptions = {
  apply: boolean;
  allowProduction: boolean;
  expectedHost: string;
  envFile: string;
  profile?: string;
  maxOrders: number;
  maxObjects: number;
  maxBatches: number;
  maxTotalBytes: number;
};

export function parseMetadataArgs(argv: readonly string[]): MetadataCliOptions {
  const options: MetadataCliOptions = {
    apply: false,
    allowProduction: false,
    expectedHost: "",
    envFile: ".env",
    maxOrders: 100,
    maxObjects: 50,
    maxBatches: 1,
    maxTotalBytes: 1024 * 1024 * 1024,
  };
  for (const argument of argv) {
    if (argument === "--apply") options.apply = true;
    else if (argument === "--allow-production") options.allowProduction = true;
    else if (argument.startsWith("--expected-host=")) {
      options.expectedHost = argument.slice("--expected-host=".length);
    } else if (argument.startsWith("--env-file=")) {
      options.envFile = argument.slice("--env-file=".length);
    } else if (argument.startsWith("--profile=")) {
      options.profile = argument.slice("--profile=".length);
    } else if (argument.startsWith("--max-batches=")) {
      options.maxBatches = Number(argument.slice("--max-batches=".length));
    } else if (argument.startsWith("--max-total-bytes=")) {
      options.maxTotalBytes = Number(
        argument.slice("--max-total-bytes=".length),
      );
    } else if (argument.startsWith("--max-orders=")) {
      options.maxOrders = Number(argument.slice("--max-orders=".length));
    } else if (argument.startsWith("--max-objects=")) {
      options.maxObjects = Number(argument.slice("--max-objects=".length));
    } else throw new MetadataSyncError("UnknownArgument");
  }
  if (
    !options.expectedHost ||
    !/^[a-zA-Z0-9.-]+$/.test(options.expectedHost) ||
    !options.envFile ||
    (options.profile !== undefined && !options.profile) ||
    !Number.isInteger(options.maxOrders) ||
    options.maxOrders < 1 ||
    options.maxOrders > 500 ||
    !Number.isInteger(options.maxObjects) ||
    options.maxObjects < 1 ||
    options.maxObjects > 100 ||
    !Number.isInteger(options.maxBatches) ||
    options.maxBatches < 1 ||
    options.maxBatches > 1000 ||
    (!options.apply && options.maxBatches !== 1) ||
    !Number.isSafeInteger(options.maxTotalBytes) ||
    options.maxTotalBytes < 1 ||
    options.maxTotalBytes > 1024 * 1024 * 1024
  ) {
    throw new MetadataSyncError("InvalidArguments");
  }
  return options;
}

/** Ignore inherited database variables; the selected file determines the target. */
export function metadataDatabaseConfig(
  options: MetadataCliOptions,
  environment: Record<string, string | undefined>,
): ClientConfig {
  let config: ClientConfig;
  if (environment.PGHOST) {
    if (
      !environment.PGDATABASE ||
      !environment.PGUSER ||
      !environment.PGPASSWORD
    ) {
      throw new MetadataSyncError("IncompleteDatabaseConfiguration");
    }
    config = {
      host: environment.PGHOST,
      port: Number(environment.PGPORT || "5432"),
      database: environment.PGDATABASE,
      user: environment.PGUSER,
      password: environment.PGPASSWORD,
    };
  } else {
    let url: URL;
    try {
      url = new URL(environment.DATABASE_URL || "");
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !url.hostname ||
        !url.pathname.slice(1) ||
        !url.username ||
        !url.password
      ) {
        throw new Error("InvalidDatabaseConfiguration");
      }
      config = {
        host: url.hostname,
        port: Number(url.port || "5432"),
        database: decodeURIComponent(url.pathname.slice(1)),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      };
    } catch {
      throw new MetadataSyncError("InvalidDatabaseConfiguration");
    }
  }
  if (
    config.host !== options.expectedHost ||
    !Number.isInteger(config.port) ||
    (config.port || 0) < 1 ||
    (config.port || 0) > 65535
  ) {
    throw new MetadataSyncError("DatabaseTargetMismatch");
  }
  const production =
    ["prod", "production"].includes(
      String(environment.APP_ENV || environment.NODE_ENV || "").toLowerCase(),
    ) || /^ep-patient-haze-ad4bd8tz(?:-pooler)?\./.test(config.host);
  if (options.apply && production && !options.allowProduction) {
    throw new MetadataSyncError("ProductionApplyRequiresExplicitFlag");
  }
  return {
    ...config,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
    application_name: "dbac_source_metadata",
  };
}

/** Supports CLI login sessions while keeping exported credentials in memory. */
export function metadataCredentials(profile: string) {
  const provider = defaultProvider({ profile });
  return async () => {
    try {
      return await provider();
    } catch {
      try {
        const { stdout } = await promisify(execFile)(
          "aws",
          [
            "configure",
            "export-credentials",
            "--profile",
            profile,
            "--format",
            "process",
          ],
          { timeout: 10_000, maxBuffer: 64 * 1024 },
        );
        const credentials = JSON.parse(stdout);
        if (!credentials.AccessKeyId || !credentials.SecretAccessKey)
          throw new Error();
        return {
          accessKeyId: credentials.AccessKeyId as string,
          secretAccessKey: credentials.SecretAccessKey as string,
          sessionToken: credentials.SessionToken as string | undefined,
          expiration: credentials.Expiration
            ? new Date(credentials.Expiration)
            : undefined,
        };
      } catch {
        throw new MetadataSyncError("AwsLoginRequired");
      }
    }
  };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const options = parseMetadataArgs(argv);
  const environment = parseDotenv(readFileSync(options.envFile));
  const config = metadataDatabaseConfig(options, environment);
  const database = new Client(config);
  const s3 = new S3Client({
    region: "us-west-1",
    credentials: options.profile
      ? metadataCredentials(options.profile)
      : undefined,
    maxAttempts: 2,
  });
  let downloadedBytes = 0;
  let downloadedObjects = 0;
  let cacheBytes = 0;
  const cache = new Map<string, Uint8Array>();
  const started = Date.now();
  const readObject = async (key: string) => {
    validateRawKey(key);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    if (downloadedBytes >= options.maxTotalBytes)
      throw new MetadataSyncError("DownloadBudgetExceeded");
    const object = await s3.send(
      new GetObjectCommand({ Bucket: DBAC_BUCKET, Key: key }),
    );
    if (
      !object.Body ||
      (object.ContentLength || 0) > MAX_COMPRESSED_OBJECT_BYTES
    ) {
      if (object.Body && "destroy" in object.Body) object.Body.destroy();
      throw new MetadataSyncError("SourceObjectTooLargeOrMissing");
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of object.Body as AsyncIterable<Uint8Array>) {
      length += chunk.byteLength;
      if (length > MAX_COMPRESSED_OBJECT_BYTES) {
        throw new MetadataSyncError("SourceObjectTooLarge");
      }
      downloadedBytes += chunk.byteLength;
      if (downloadedBytes > options.maxTotalBytes) {
        throw new MetadataSyncError("DownloadBudgetExceeded");
      }
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks, length);
    downloadedObjects += 1;
    const cacheLimit = 32 * 1024 * 1024;
    while (cacheBytes + length > cacheLimit && cache.size) {
      const oldest = cache.keys().next().value!;
      cacheBytes -= cache.get(oldest)!.byteLength;
      cache.delete(oldest);
    }
    cache.set(key, bytes);
    cacheBytes += length;
    return bytes;
  };
  try {
    // Resolve credentials before starting any work so expired logins fail early.
    await s3.config.credentials();
    await database.connect();
    for (let batch = 1; batch <= options.maxBatches; batch += 1) {
      const counts = await syncSourceMetadata(options, {
        database,
        readObject,
      });
      const complete = counts.selectedOrders === 0;
      // Aggregate controls only; never output credentials, payloads, keys or tags.
      console.log(
        JSON.stringify({
          ...counts,
          batch,
          complete,
          downloadedObjects,
          downloadedBytes,
          elapsedSeconds: Math.round((Date.now() - started) / 1000),
        }),
      );
      if (complete || !options.apply) break;
      if (counts.updatedOrders === 0)
        throw new MetadataSyncError("NoBackfillProgress");
    }
  } finally {
    s3.destroy();
    await database.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const code =
      error instanceof MetadataSyncError
        ? error.code
        : "SourceMetadataSyncFailed";
    console.error(JSON.stringify({ error: code }));
    process.exitCode = 1;
  });
}
