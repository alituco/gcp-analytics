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
  StopQueryExecutionCommand,
  type ResultSet,
} from "@aws-sdk/client-athena";
import { setTimeout as delay } from "node:timers/promises";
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

export type AthenaQueryRow = Record<string, string | null>;

export type StreamAthenaQueryOptions = Pick<
  RunAthenaQueryOptions,
  "timeoutMs"
> & {
  signal?: AbortSignal;
  onExecutionStage?: (
    stage: "submitted" | "succeeded",
    queryId: string,
  ) => void;
};

export class AthenaQueryTimeoutError extends Error {
  constructor(
    readonly queryExecutionId: string,
    readonly timeoutMs: number,
  ) {
    super(`Athena query timed out after ${timeoutMs / 1000}s`);
  }
}

export type StreamAthenaQueryResult = {
  queryExecutionId: string;
  rowCount: number;
  /** Null when Athena does not report scan statistics. */
  dataScannedBytes: number | null;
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

  const allRows: AthenaQueryRow[] = [];
  await streamAthenaQueryRows(
    sql,
    async (rows) => {
      allRows.push(...rows);
    },
    options,
  );
  setCached(cacheKey, allRows, cacheTtlSeconds);
  return allRows;
}

/**
 * Execute once and deliver one parsed result page at a time, without caching or
 * retaining earlier pages. Awaiting the callback provides backpressure: the
 * next page is not requested until the current batch has been consumed.
 *
 * Empty batches are omitted. Callback failures stop pagination and propagate
 * unchanged. Row values and first-page header handling match runAthenaQuery.
 */
export async function streamAthenaQueryRows(
  sql: string,
  onRows: (rows: AthenaQueryRow[]) => Promise<void>,
  options: StreamAthenaQueryOptions = {},
): Promise<StreamAthenaQueryResult> {
  // 1. Start the query
  // When the workgroup has Managed Query Results enabled, passing
  // ResultConfiguration causes an InvalidRequestException. Only set it
  // when ATHENA_USE_MANAGED_RESULTS is not "true".
  const useManagedResults = process.env.ATHENA_USE_MANAGED_RESULTS === "true";

  options.signal?.throwIfAborted();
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
  const deadline = AbortSignal.timeout(Math.ceil(timeoutMs));
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  let dataScannedBytes: number | null = null;
  let pollMs = INITIAL_POLL_MS;
  options.onExecutionStage?.("submitted", queryId);

  try {
    for (;;) {
      await delay(pollMs, undefined, { signal });
      pollMs = Math.min(Math.round(pollMs * 1.5), MAX_POLL_MS);
      const exec = await athena.send(
        new GetQueryExecutionCommand({ QueryExecutionId: queryId }),
        { abortSignal: signal },
      );
      const state = exec.QueryExecution?.Status?.State;
      if (state === QueryExecutionState.SUCCEEDED) {
        dataScannedBytes =
          exec.QueryExecution?.Statistics?.DataScannedInBytes ?? null;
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
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    // Cancelling a local wait does not stop Athena. Use a fresh, bounded
    // signal so we can still request cancellation after the deadline.
    await athena
      .send(new StopQueryExecutionCommand({ QueryExecutionId: queryId }), {
        abortSignal: AbortSignal.timeout(2_000),
      })
      .catch(() => undefined);
    options.signal?.throwIfAborted();
    throw new AthenaQueryTimeoutError(queryId, timeoutMs);
  }
  options.onExecutionStage?.("succeeded", queryId);

  // 3. Paginate through results
  let rowCount = 0;
  let nextToken: string | undefined;
  let isFirstPage = true;

  do {
    const page = await athena.send(
      new GetQueryResultsCommand({
        QueryExecutionId: queryId,
        NextToken: nextToken,
      }),
      { abortSignal: options.signal },
    );

    const rs: ResultSet | undefined = page.ResultSet;
    const columns =
      rs?.ResultSetMetadata?.ColumnInfo?.map((c) => c.Name ?? "") ?? [];
    const dataRows = rs?.Rows ?? [];

    // The first row of the first page is the header — skip it.
    const startIdx = isFirstPage ? 1 : 0;

    const rows: AthenaQueryRow[] = [];
    for (let i = startIdx; i < dataRows.length; i++) {
      const row: AthenaQueryRow = {};
      const cells = dataRows[i].Data ?? [];
      for (let c = 0; c < columns.length; c++) {
        row[columns[c]] = cells[c]?.VarCharValue ?? null;
      }
      rows.push(row);
    }

    if (rows.length > 0) {
      rowCount += rows.length;
      await onRows(rows);
    }

    isFirstPage = false;
    nextToken = page.NextToken;
  } while (nextToken);

  return { queryExecutionId: queryId, rowCount, dataScannedBytes };
}
