/**
 * Generic Athena query-execution helper.
 *
 * Starts a query, polls until it finishes, and returns typed rows.
 * Uses the AWS SDK v3 Athena client that is already a project dependency.
 */
import { loadEnvironment } from "../../config/loadEnvironment";
// Respect staging isolation; importing dotenv/config here also loaded .env
// and silently supplied production-only credentials to the staging API.
loadEnvironment();

import {
  AthenaClient,
  StartQueryExecutionCommand,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  QueryExecutionState,
  type ResultSet,
} from "@aws-sdk/client-athena";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

const envAccessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
const envSecretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
const envCredentials =
  envAccessKeyId && envSecretAccessKey
    ? {
        accessKeyId: envAccessKeyId,
        secretAccessKey: envSecretAccessKey,
        sessionToken: process.env.AWS_SESSION_TOKEN?.trim() || undefined,
      }
    : undefined;

// ── client singleton ────────────────────────────────────────────────────────
const athena = new AthenaClient({
  region: process.env.AWS_REGION ?? "us-east-1",
  credentials:
    envCredentials ??
    (process.env.AWS_PROFILE
      ? defaultProvider({ profile: process.env.AWS_PROFILE })
      : undefined),
});

const ATHENA_DATABASE = process.env.ATHENA_DATABASE ?? "gcp_bronze";
const ATHENA_OUTPUT =
  process.env.ATHENA_OUTPUT_LOCATION ??
  "s3://gcp-lake-dev/athena-query-results/";
const ATHENA_WORKGROUP = process.env.ATHENA_WORKGROUP ?? "primary";
const ATHENA_CACHE_TTL_SECONDS = Number(
  process.env.ATHENA_CACHE_TTL_SECONDS ?? "300",
);
const ATHENA_CACHE_MAX_ENTRIES = Number(
  process.env.ATHENA_CACHE_MAX_ENTRIES ?? "200",
);

const INITIAL_POLL_MS = 200; // start polling fast
const MAX_POLL_MS = 2000; // cap backoff at 2s
const TIMEOUT_MS = 120_000; // hard timeout — 2 min

type CacheEntry = {
  expiresAt: number;
  value: Record<string, string | null>[];
};

export type RunAthenaQueryOptions = {
  cacheTtlSeconds?: number;
  timeoutMs?: number;
};

const queryCache = new Map<string, CacheEntry>();

function getCached(cacheKey: string, ttlSeconds: number) {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return null;
  const entry = queryCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    queryCache.delete(cacheKey);
    return null;
  }
  return entry.value;
}

function setCached(
  cacheKey: string,
  value: Record<string, string | null>[],
  ttlSeconds: number,
) {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return;
  queryCache.set(cacheKey, {
    expiresAt: Date.now() + ttlSeconds * 1000,
    value,
  });
  if (queryCache.size > ATHENA_CACHE_MAX_ENTRIES) {
    const oldestKey = queryCache.keys().next().value as string | undefined;
    if (oldestKey) queryCache.delete(oldestKey);
  }
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Execute an Athena SQL string and return the result rows as plain objects.
 *
 * Each row is a `Record<string, string | null>` keyed by the column name
 * returned in the result-set metadata.
 */
export async function runAthenaQuery(
  sql: string,
  options: RunAthenaQueryOptions = {},
): Promise<Record<string, string | null>[]> {
  const cacheTtlSeconds = options.cacheTtlSeconds ?? ATHENA_CACHE_TTL_SECONDS;
  const cacheKey = `${cacheTtlSeconds}\u0000${sql}`;
  const cached = getCached(cacheKey, cacheTtlSeconds);
  if (cached) return cached;
  // 1. Start the query
  // When the workgroup has Managed Query Results enabled, passing
  // ResultConfiguration causes an InvalidRequestException. Only set it
  // when ATHENA_USE_MANAGED_RESULTS is not "true".
  const useManagedResults = process.env.ATHENA_USE_MANAGED_RESULTS === "true";

  const startResp = await athena.send(
    new StartQueryExecutionCommand({
      QueryString: sql,
      QueryExecutionContext: { Database: ATHENA_DATABASE },
      WorkGroup: ATHENA_WORKGROUP,
      ...(useManagedResults
        ? {}
        : { ResultConfiguration: { OutputLocation: ATHENA_OUTPUT } }),
    }),
  );

  const queryId = startResp.QueryExecutionId;
  if (!queryId) throw new Error("Athena did not return a QueryExecutionId");

  // 2. Poll until terminal state (exponential backoff: 200→300→450→…→2000ms)
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let state: string | undefined;
  let pollMs = INITIAL_POLL_MS;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    pollMs = Math.min(Math.round(pollMs * 1.5), MAX_POLL_MS);

    const exec = await athena.send(
      new GetQueryExecutionCommand({ QueryExecutionId: queryId }),
    );
    state = exec.QueryExecution?.Status?.State;

    if (state === QueryExecutionState.SUCCEEDED) {
      break;
    }

    if (
      state === QueryExecutionState.FAILED ||
      state === QueryExecutionState.CANCELLED
    ) {
      const reason =
        exec.QueryExecution?.Status?.StateChangeReason ?? "unknown error";
      throw new Error(`Athena query ${state}: ${reason}`);
    }

    // still running / queued — next iteration will sleep and retry
  }

  if (state !== QueryExecutionState.SUCCEEDED) {
    throw new Error(`Athena query timed out after ${timeoutMs / 1000}s`);
  }

  // 3. Paginate through results
  const allRows: Record<string, string | null>[] = [];
  let nextToken: string | undefined;
  let isFirstPage = true;

  do {
    const page = await athena.send(
      new GetQueryResultsCommand({
        QueryExecutionId: queryId,
        NextToken: nextToken,
      }),
    );

    const rs: ResultSet | undefined = page.ResultSet;
    const columns =
      rs?.ResultSetMetadata?.ColumnInfo?.map((c) => c.Name ?? "") ?? [];
    const dataRows = rs?.Rows ?? [];

    // The first row of the first page is the header — skip it.
    const startIdx = isFirstPage ? 1 : 0;

    for (let i = startIdx; i < dataRows.length; i++) {
      const row: Record<string, string | null> = {};
      const cells = dataRows[i].Data ?? [];
      for (let c = 0; c < columns.length; c++) {
        row[columns[c]] = cells[c]?.VarCharValue ?? null;
      }
      allRows.push(row);
    }

    isFirstPage = false;
    nextToken = page.NextToken;
  } while (nextToken);

  setCached(cacheKey, allRows, cacheTtlSeconds);
  return allRows;
}

// ── helpers ─────────────────────────────────────────────────────────────────
function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
