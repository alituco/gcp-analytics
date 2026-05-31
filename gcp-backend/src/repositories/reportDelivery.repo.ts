import type { PoolClient } from "pg";

import { pool } from "../config/db";

export type DbReportDeliveryConfig = {
  id: number;
  brand_key: string;
  report_key: string;
  is_active: boolean;
  store_mode: string;
  schedule_enabled: boolean;
  schedule_cron: string | null;
  schedule_frequency: string;
  schedule_day_of_week: number | null;
  schedule_day_of_month: number | null;
  schedule_time_local: string;
  schedule_timezone: string;
  manual_send_enabled: boolean;
  email_subject_template: string | null;
  email_body_template: string | null;
  updated_at: Date;
};

type ColumnMeta = {
  dataType: string;
  udtName: string;
};

type RelationPresence = {
  selectedStores: boolean;
  recipients: boolean;
};

type DbReportDeliveryConfigRow = DbReportDeliveryConfig & {
  __selected_store_ids?: unknown;
  __recipients?: unknown;
};

let cachedConfigColumns: Map<string, ColumnMeta> | null = null;
let cachedRelationPresence: RelationPresence | null = null;
let attemptedReportDeliveryConfigUpgrade = false;

async function withClient<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

function hasColumn(
  columns: Map<string, ColumnMeta>,
  columnName: string,
): boolean {
  return columns.has(columnName);
}

async function getConfigColumns(
  client: PoolClient,
): Promise<Map<string, ColumnMeta>> {
  if (cachedConfigColumns) return cachedConfigColumns;

  const { rows } = await client.query<{
    column_name: string;
    data_type: string;
    udt_name: string;
  }>(
    `
      SELECT column_name, data_type, udt_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'report_delivery_configs'
    `,
  );

  const out = new Map<string, ColumnMeta>();
  for (const row of rows) {
    out.set(row.column_name, {
      dataType: row.data_type,
      udtName: row.udt_name,
    });
  }

  if (
    !attemptedReportDeliveryConfigUpgrade &&
    (!out.has("email_subject_template") || !out.has("email_body_template"))
  ) {
    attemptedReportDeliveryConfigUpgrade = true;
    try {
      await client.query(`
        ALTER TABLE public.report_delivery_configs
          ADD COLUMN IF NOT EXISTS email_subject_template text,
          ADD COLUMN IF NOT EXISTS email_body_template text
      `);
      cachedConfigColumns = null;
      return getConfigColumns(client);
    } catch {
      // Keep compatibility mode if the DB user cannot migrate schema.
    }
  }

  cachedConfigColumns = out;
  return out;
}

async function getRelationPresence(
  client: PoolClient,
): Promise<RelationPresence> {
  if (cachedRelationPresence) return cachedRelationPresence;

  const { rows } = await client.query<{
    selected_rel: string | null;
    recipient_rel: string | null;
  }>(
    `
      SELECT
        to_regclass('public.report_delivery_selected_stores') AS selected_rel,
        to_regclass('public.report_delivery_recipients') AS recipient_rel
    `,
  );

  const row = rows[0];
  let presence: RelationPresence = {
    selectedStores: Boolean(row?.selected_rel),
    recipients: Boolean(row?.recipient_rel),
  };

  // Backward-compatible bootstrap: some environments have configs + recipients
  // but are missing the selected stores relation.
  if (!presence.selectedStores) {
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS public.report_delivery_selected_stores (
          config_id BIGINT NOT NULL
            REFERENCES public.report_delivery_configs(id) ON DELETE CASCADE,
          store_id_num INTEGER NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (config_id, store_id_num)
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS report_delivery_selected_stores_store_id_num_idx
          ON public.report_delivery_selected_stores (store_id_num)
      `);
      presence = { ...presence, selectedStores: true };
    } catch {
      // If CREATE privileges are not available, keep compatibility fallback mode.
      presence = { ...presence, selectedStores: false };
    }
  }

  cachedRelationPresence = presence;
  return cachedRelationPresence;
}

function buildConfigProjection(columns: Map<string, ColumnMeta>): string {
  return [
    "id",
    "brand_key",
    "report_key",
    hasColumn(columns, "is_active")
      ? "is_active"
      : "true::boolean AS is_active",
    "store_mode",
    hasColumn(columns, "schedule_enabled")
      ? "schedule_enabled"
      : "false::boolean AS schedule_enabled",
    hasColumn(columns, "schedule_cron")
      ? "schedule_cron"
      : "null::text AS schedule_cron",
    hasColumn(columns, "schedule_frequency")
      ? "schedule_frequency"
      : "'daily'::text AS schedule_frequency",
    hasColumn(columns, "schedule_day_of_week")
      ? "schedule_day_of_week"
      : "null::integer AS schedule_day_of_week",
    hasColumn(columns, "schedule_day_of_month")
      ? "schedule_day_of_month"
      : "null::integer AS schedule_day_of_month",
    hasColumn(columns, "schedule_time_local")
      ? "schedule_time_local"
      : "'08:00'::text AS schedule_time_local",
    hasColumn(columns, "schedule_timezone")
      ? "schedule_timezone"
      : "'America/Phoenix'::text AS schedule_timezone",
    hasColumn(columns, "manual_send_enabled")
      ? "manual_send_enabled"
      : "true::boolean AS manual_send_enabled",
    hasColumn(columns, "email_subject_template")
      ? "email_subject_template"
      : "null::text AS email_subject_template",
    hasColumn(columns, "email_body_template")
      ? "email_body_template"
      : "null::text AS email_body_template",
    hasColumn(columns, "updated_at") ? "updated_at" : "now() AS updated_at",
    hasColumn(columns, "selected_store_ids")
      ? "selected_store_ids AS __selected_store_ids"
      : "null::jsonb AS __selected_store_ids",
    hasColumn(columns, "recipients")
      ? "recipients AS __recipients"
      : "null::jsonb AS __recipients",
  ].join(",\n          ");
}

function parseNumberList(raw: unknown): number[] {
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? (() => {
          const text = raw.trim();
          if (!text) return [];
          try {
            const parsed = JSON.parse(text) as unknown;
            return Array.isArray(parsed) ? parsed : text.split(",");
          } catch {
            return text.split(",");
          }
        })()
      : [];

  const seen = new Set<number>();
  for (const value of values) {
    const n = Number.parseInt(String(value).trim(), 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

function parseStringList(raw: unknown): string[] {
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? (() => {
          const text = raw.trim();
          if (!text) return [];
          try {
            const parsed = JSON.parse(text) as unknown;
            return Array.isArray(parsed) ? parsed : text.split(",");
          } catch {
            return text.split(",");
          }
        })()
      : [];

  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const email = String(value ?? "")
      .trim()
      .toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

function coerceForColumn(value: unknown, column: ColumnMeta): unknown {
  const dt = column.dataType.toLowerCase();
  const udt = column.udtName.toLowerCase();

  if (dt === "json" || dt === "jsonb") {
    return JSON.stringify(value);
  }
  if (udt.startsWith("_")) {
    return value;
  }
  if (dt.includes("character") || dt === "text") {
    return JSON.stringify(value);
  }
  return value;
}

async function selectStoresByConfigId(
  client: PoolClient,
  configId: number,
): Promise<number[]> {
  const { rows } = await client.query<{ store_id_num: number }>(
    `
      SELECT store_id_num
      FROM report_delivery_selected_stores
      WHERE config_id = $1
      ORDER BY store_id_num ASC
    `,
    [configId],
  );
  return rows.map((r) => Number(r.store_id_num));
}

async function selectRecipientsByConfigId(
  client: PoolClient,
  configId: number,
): Promise<string[]> {
  const { rows } = await client.query<{ email: string }>(
    `
      SELECT email
      FROM report_delivery_recipients
      WHERE config_id = $1
      ORDER BY lower(email) ASC
    `,
    [configId],
  );
  return rows.map((r) => String(r.email));
}

export async function getReportDeliveryConfig(
  brandKey: string,
  reportKey: string,
): Promise<{
  config: DbReportDeliveryConfig;
  selectedStoreIds: number[];
  recipients: string[];
} | null> {
  return withClient(async (client) => {
    const [configColumns, relationPresence] = await Promise.all([
      getConfigColumns(client),
      getRelationPresence(client),
    ]);
    const projection = buildConfigProjection(configColumns);

    const { rows } = await client.query<DbReportDeliveryConfigRow>(
      `
        SELECT
          ${projection}
        FROM report_delivery_configs
        WHERE brand_key = $1
          AND report_key = $2
        LIMIT 1
      `,
      [brandKey, reportKey],
    );

    const config = rows[0];
    if (!config) return null;

    const [selectedStoreIds, recipients] = await Promise.all([
      relationPresence.selectedStores
        ? selectStoresByConfigId(client, config.id)
        : Promise.resolve(parseNumberList(config.__selected_store_ids)),
      relationPresence.recipients
        ? selectRecipientsByConfigId(client, config.id)
        : Promise.resolve(parseStringList(config.__recipients)),
    ]);

    return {
      config,
      selectedStoreIds,
      recipients,
    };
  });
}

export type UpsertReportDeliveryConfigInput = {
  brandKey: string;
  reportKey: string;
  storeMode: "include" | "exclude";
  selectedStoreIds: number[];
  recipients: string[];
  scheduleEnabled: boolean;
  scheduleFrequency: "daily" | "weekly" | "monthly";
  scheduleDayOfWeek: number | null;
  scheduleDayOfMonth: number | null;
  scheduleTimeLocal: string;
  scheduleCron: string | null;
  scheduleTimezone: string;
  manualSendEnabled: boolean;
  emailSubjectTemplate: string | null;
  emailBodyTemplate: string | null;
};

export async function upsertReportDeliveryConfig(
  input: UpsertReportDeliveryConfigInput,
): Promise<{
  config: DbReportDeliveryConfig;
  selectedStoreIds: number[];
  recipients: string[];
}> {
  return withClient(async (client) => {
    const [configColumns, relationPresence] = await Promise.all([
      getConfigColumns(client),
      getRelationPresence(client),
    ]);
    const projection = buildConfigProjection(configColumns);

    const insertCols: string[] = ["brand_key", "report_key", "store_mode"];
    const insertVals: string[] = ["$1", "$2", "$3"];
    const params: unknown[] = [
      input.brandKey,
      input.reportKey,
      input.storeMode,
    ];
    const updateClauses: string[] = ["store_mode = EXCLUDED.store_mode"];

    const addInsertParam = (col: string, value: unknown) => {
      params.push(value);
      insertCols.push(col);
      insertVals.push(`$${params.length}`);
      updateClauses.push(`${col} = EXCLUDED.${col}`);
    };

    if (hasColumn(configColumns, "schedule_enabled")) {
      addInsertParam("schedule_enabled", input.scheduleEnabled);
    }
    if (hasColumn(configColumns, "schedule_frequency")) {
      addInsertParam("schedule_frequency", input.scheduleFrequency);
    }
    if (hasColumn(configColumns, "schedule_day_of_week")) {
      addInsertParam("schedule_day_of_week", input.scheduleDayOfWeek);
    }
    if (hasColumn(configColumns, "schedule_day_of_month")) {
      addInsertParam("schedule_day_of_month", input.scheduleDayOfMonth);
    }
    if (hasColumn(configColumns, "schedule_time_local")) {
      addInsertParam("schedule_time_local", input.scheduleTimeLocal);
    }
    if (hasColumn(configColumns, "schedule_cron")) {
      addInsertParam("schedule_cron", input.scheduleCron);
    }
    if (hasColumn(configColumns, "schedule_timezone")) {
      addInsertParam("schedule_timezone", input.scheduleTimezone);
    }
    if (hasColumn(configColumns, "manual_send_enabled")) {
      addInsertParam("manual_send_enabled", input.manualSendEnabled);
    }
    if (hasColumn(configColumns, "email_subject_template")) {
      addInsertParam("email_subject_template", input.emailSubjectTemplate);
    }
    if (hasColumn(configColumns, "email_body_template")) {
      addInsertParam("email_body_template", input.emailBodyTemplate);
    }
    if (
      !relationPresence.selectedStores &&
      hasColumn(configColumns, "selected_store_ids")
    ) {
      addInsertParam(
        "selected_store_ids",
        coerceForColumn(
          input.selectedStoreIds,
          configColumns.get("selected_store_ids") as ColumnMeta,
        ),
      );
    }
    if (
      !relationPresence.recipients &&
      hasColumn(configColumns, "recipients")
    ) {
      addInsertParam(
        "recipients",
        coerceForColumn(
          input.recipients,
          configColumns.get("recipients") as ColumnMeta,
        ),
      );
    }
    if (hasColumn(configColumns, "updated_at")) {
      insertCols.push("updated_at");
      insertVals.push("now()");
      updateClauses.push("updated_at = now()");
    }

    await client.query("BEGIN");
    try {
      const { rows } = await client.query<DbReportDeliveryConfig>(
        `
          INSERT INTO report_delivery_configs (
            ${insertCols.join(", ")}
          )
          VALUES (${insertVals.join(", ")})
          ON CONFLICT (brand_key, report_key)
          DO UPDATE
          SET
            ${updateClauses.join(", ")}
          RETURNING
            ${projection}
        `,
        params,
      );

      const config = rows[0];
      if (!config) {
        throw new Error("failed to upsert report delivery config");
      }

      if (relationPresence.selectedStores) {
        await client.query(
          `
            DELETE FROM report_delivery_selected_stores
            WHERE config_id = $1
          `,
          [config.id],
        );

        if (input.selectedStoreIds.length > 0) {
          for (const storeIdNum of input.selectedStoreIds) {
            await client.query(
              `
                INSERT INTO report_delivery_selected_stores (
                  config_id,
                  store_id_num
                )
                VALUES ($1, $2)
              `,
              [config.id, storeIdNum],
            );
          }
        }
      }

      if (relationPresence.recipients) {
        await client.query(
          `
            DELETE FROM report_delivery_recipients
            WHERE config_id = $1
          `,
          [config.id],
        );

        if (input.recipients.length > 0) {
          for (const email of input.recipients) {
            await client.query(
              `
                INSERT INTO report_delivery_recipients (
                  config_id,
                  email
                )
                VALUES ($1, $2)
              `,
              [config.id, email],
            );
          }
        }
      }

      await client.query("COMMIT");
      return {
        config,
        selectedStoreIds: [...input.selectedStoreIds],
        recipients: [...input.recipients],
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export type ReportDeliveryRunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed";

export type DbReportDeliveryRun = {
  id: number;
  trigger_type: "manual" | "scheduled";
  as_of_date: string;
  status: ReportDeliveryRunStatus;
  error_text: string | null;
  requested_by_email: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

export async function createReportDeliveryRun(input: {
  configId: number;
  triggerType: "manual" | "scheduled";
  requestedByUserId: number | null;
  asOfDate: string;
}): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `
      INSERT INTO report_delivery_runs (
        config_id,
        trigger_type,
        requested_by_user_id,
        as_of_date,
        status
      )
      VALUES ($1, $2, $3, $4::date, 'queued')
      RETURNING id
    `,
    [
      input.configId,
      input.triggerType,
      input.requestedByUserId,
      input.asOfDate,
    ],
  );
  const runId = rows[0]?.id;
  if (!runId) {
    throw new Error("failed to create report delivery run");
  }
  return runId;
}

export async function updateReportDeliveryRunStatus(input: {
  runId: number;
  status: ReportDeliveryRunStatus;
  errorText?: string | null;
}): Promise<void> {
  await pool.query(
    `
      UPDATE report_delivery_runs
      SET
        status = $2,
        error_text = CASE
          WHEN $2 = 'failed' THEN nullif($3, '')
          ELSE NULL
        END,
        started_at = CASE
          WHEN $2 = 'running' THEN COALESCE(started_at, now())
          ELSE started_at
        END,
        finished_at = CASE
          WHEN $2 IN ('succeeded', 'failed') THEN now()
          ELSE finished_at
        END
      WHERE id = $1
    `,
    [input.runId, input.status, input.errorText ?? null],
  );
}

export async function hasScheduledRunForDate(
  configId: number,
  asOfDate: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ id: number }>(
    `
      SELECT id
      FROM report_delivery_runs
      WHERE config_id = $1
        AND trigger_type = 'scheduled'
        AND as_of_date = $2::date
      LIMIT 1
    `,
    [configId, asOfDate],
  );
  return rows.length > 0;
}

export async function listReportDeliveryRuns(
  brandKey: string,
  reportKey: string,
  limit: number,
): Promise<DbReportDeliveryRun[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const { rows } = await pool.query<DbReportDeliveryRun>(
    `
      SELECT
        r.id,
        r.trigger_type,
        r.as_of_date::text AS as_of_date,
        r.status,
        r.error_text,
        u.email AS requested_by_email,
        r.created_at,
        r.started_at,
        r.finished_at
      FROM report_delivery_runs r
      JOIN report_delivery_configs c
        ON c.id = r.config_id
      LEFT JOIN users u
        ON u.id = r.requested_by_user_id
      WHERE c.brand_key = $1
        AND c.report_key = $2
      ORDER BY r.created_at DESC
      LIMIT $3
    `,
    [brandKey, reportKey, safeLimit],
  );
  return rows;
}
