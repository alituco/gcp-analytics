import { pool } from "../../config/db";
import { getDailyFlashFiscalBounds } from "../../repositories/fiscalPeriods.repo";
import {
  appendAiCopilotTurn,
  createAiCopilotSession,
  getAiCopilotSessionById,
  listAiCopilotSessionsForUser,
  listAiCopilotTurnsForSession,
  logAiCopilotSqlExecution,
  updateAiCopilotSessionMetadata,
} from "../../repositories/aiCopilot.repo";
import type {
  AiCopilotChartSpec,
  AiCopilotSummary,
  AiProvider,
} from "../ai/aiProvider";
import { OpenAiProvider } from "../ai/openaiProvider";

const BRAND_KEY = "rusty_taco";
const MAX_ROWS = Number.parseInt(process.env.AI_COPILOT_MAX_ROWS ?? "200", 10);
const QUERY_TIMEOUT_MS = Number.parseInt(
  process.env.AI_COPILOT_QUERY_TIMEOUT_MS ?? "15000",
  10,
);
const AGENT_MAX_SQL_STEPS = Math.min(
  20,
  Math.max(
    1,
    Number.parseInt(process.env.AI_COPILOT_AGENT_MAX_SQL_STEPS ?? "10", 10) ||
      10,
  ),
);
const FORCE_AGENTIC_MODE =
  String(process.env.AI_COPILOT_FORCE_AGENTIC ?? "false")
    .trim()
    .toLowerCase() === "true";

const ALLOWLISTED_TABLES: string[] = [
  "public.plum_daily_store_sales",
  "public.plum_daily_store_labor",
  "public.plum_hourly_store_labor",
  "public.plum_daily_store_invoices",
  "public.plum_daily_store_invoice_items",
  "serving.fact_store_day_item_cogs",
  "public.stores",
  "public.fiscal_periods",
];
const ALLOWLISTED_SHORT_TO_FULL_TABLE: Record<string, string> = {
  ...ALLOWLISTED_TABLES.reduce(
    (acc, fullName) => {
      const short = fullName.split(".")[1] ?? "";
      if (short) acc[short.toLowerCase()] = fullName;
      return acc;
    },
    {} as Record<string, string>,
  ),
  plum_daily_sales: "public.plum_daily_store_sales",
};

const AGENT_SCHEMA_GUIDE = [
  "public.stores columns: id (internal PK), brand_key, store_key (external store key), display_name (store name), is_active, comp",
  "comp store means stores.comp = true (not just is_active = true).",
  "IMPORTANT: Always scope stores by numeric(store_key). Do not filter by stores.id directly.",
  "For fact tables, join to public.stores and scope by numeric(store_key) to keep store-key semantics.",
  "CANONICAL NET SALES SOURCE: use public.plum_daily_store_sales.net_sales for all store/day net sales, revenue, average check, and percentage-of-net-sales denominators.",
  "CANONICAL CHECKS / TRAFFIC SOURCE: use public.plum_daily_store_sales.trans_count for checks, transactions, and traffic.",
  "If the user says plum_daily_sales, they mean public.plum_daily_store_sales.",
  "public.plum_daily_store_sales columns: brand_key, store_id, business_date, trans_count, net_sales, no_data",
  "public.plum_daily_store_labor columns: brand_key, store_id, business_date, labor_hours, ideal_hours, labor_cost, no_data",
  "public.plum_hourly_store_labor columns: brand_key, store_id, business_date, hour_index, labor_hours, ideal_hours, labor_cost, sales_cents, no_data",
  "public.plum_daily_store_invoices columns: brand_key, store_id, business_date, invoice_pk, supplier_name, no_data",
  "public.plum_daily_store_invoice_items columns: brand_key, store_id, business_date, invoice_pk, item_name, cust_ing_catgry_name, quantity, total_price, no_data",
  "serving.fact_store_day_item_cogs columns: brand_key, store_id, business_date, cogs_item_id, qty_sold, sales_cents, cogs_cents, source_system",
  "IMPORTANT: serving.fact_store_day_item_cogs.sales_cents is item-level matched sales, not total store net sales. Do not use it for net sales totals.",
  "public.fiscal_periods columns: brand_key, period_type, start_date, end_date, fiscal_year, fiscal_quarter",
].join("\n");

type CopilotFilterMode = "fiscal" | "custom" | "inferred";
type CopilotFiscalPeriod = "WTD" | "PTD" | "QTD" | "YTD";
type CopilotQuestionKind =
  | "invoice_expensive"
  | "invoice_item_weekly_trend"
  | "labor_waste"
  | "store_labor_hourly_pay"
  | "net_sales_summary"
  | "checks_summary"
  | "top_store_labor"
  | "top_store_labor_pct"
  | "top_store_sales"
  | "comp_store_count"
  | "store_lookup"
  | "generic";

export type CopilotFilters = {
  storeIds: number[];
  mode: CopilotFilterMode;
  fiscalPeriod?: CopilotFiscalPeriod;
  asOf?: string;
  startDate?: string;
  endDate?: string;
};

export type CopilotComparisonWindow = {
  current: { start: string; end: string };
  prior: { start: string; end: string };
};

export type CopilotQueryResult = {
  sessionId: number;
  answer: string;
  insights: string[];
  followUps: string[];
  chart: AiCopilotChartSpec | null;
  table: { columns: string[]; rows: Array<Record<string, unknown>> };
  sql: string;
  meta: {
    model: string;
    durationMs: number;
    rowCount: number;
    comparisonWindow?: CopilotComparisonWindow;
  };
};

export type CopilotSessionSummary = {
  id: number;
  title: string;
  isShared: boolean;
  isOwner: boolean;
  lastQuestion: string | null;
  lastTurnAt: string | null;
  turnCount: number;
  updatedAt: string;
};

export type CopilotSessionTurn = {
  id: number;
  turnNo: number;
  question: string;
  answer: string;
  insights: string[];
  followUps: string[];
  chart: AiCopilotChartSpec | null;
  table: { columns: string[]; rows: Array<Record<string, unknown>> };
  sql: string;
  createdAt: string;
};

export type CopilotSessionDetail = {
  id: number;
  title: string;
  isShared: boolean;
  isOwner: boolean;
  createdAt: string;
  updatedAt: string;
  turns: CopilotSessionTurn[];
};

class CopilotValidationError extends Error {}

function createAiProvider(): AiProvider {
  const configured = String(process.env.AI_COPILOT_PROVIDER ?? "openai")
    .trim()
    .toLowerCase();
  if (configured === "openai") return new OpenAiProvider();
  console.warn(
    `[ai-copilot] unknown provider "${configured}", falling back to openai`,
  );
  return new OpenAiProvider();
}

const provider = createAiProvider();

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function assertYmd(value: string | undefined, fieldName: string): string {
  const normalized = String(value ?? "").trim();
  if (!normalized || !isYmd(normalized)) {
    throw new CopilotValidationError(`${fieldName} must be YYYY-MM-DD`);
  }
  return normalized;
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function shiftDays(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return toYmd(d);
}

function shiftWeeks(ymd: string, n: number): string {
  return shiftDays(ymd, n * 7);
}

function startOfWeekMonday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return toYmd(d);
}

function diffDaysInclusive(start: string, end: string): number {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const ms = e.getTime() - s.getTime();
  if (!Number.isFinite(ms)) return 0;
  return Math.floor(ms / (24 * 60 * 60 * 1000)) + 1;
}

function inferFiscalPeriodFromQuestion(
  question: string,
): CopilotFiscalPeriod | null {
  const q = String(question ?? "").toLowerCase();
  if (/\b(ytd|year\s*to\s*date|year-to-date|this\s+year)\b/.test(q)) {
    return "YTD";
  }
  if (/\b(qtd|quarter\s*to\s*date|quarter-to-date|this\s+quarter)\b/.test(q)) {
    return "QTD";
  }
  if (
    /\b(wtd|week\s*to\s*date|week-to-date|this\s+week|current\s+week)\b/.test(q)
  ) {
    return "WTD";
  }
  if (
    /\b(ptd|period\s*to\s*date|period-to-date|this\s+period|current\s+period|last\s+period|prior\s+period)\b/.test(
      q,
    )
  ) {
    return "PTD";
  }
  return null;
}

async function latestBusinessDateForStores(
  scopedStoreKeys: number[],
): Promise<string> {
  if (scopedStoreKeys.length < 1) {
    throw new CopilotValidationError("no scoped stores available");
  }

  const { rows } = await pool.query<{ as_of: string | null }>(
    `
    SELECT MAX(d.business_date)::text AS as_of
    FROM public.plum_daily_store_sales d
    JOIN public.stores s
      ON s.id = d.store_id
     AND s.brand_key = d.brand_key
    WHERE d.brand_key = $1
      AND CASE
            WHEN s.store_key ~ '^[0-9]+$'
              THEN COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::bigint
            ELSE NULL
          END = ANY($2::bigint[])
      AND COALESCE(d.no_data, false) = false
    `,
    [BRAND_KEY, scopedStoreKeys],
  );

  const asOf = rows[0]?.as_of;
  if (!asOf || !isYmd(asOf)) {
    throw new CopilotValidationError(
      "No available Plum sales dates for the selected store scope.",
    );
  }
  return asOf;
}

async function resolveComparisonWindow(
  filters: CopilotFilters,
): Promise<CopilotComparisonWindow> {
  if (filters.mode === "fiscal") {
    const period = String(filters.fiscalPeriod ?? "")
      .trim()
      .toUpperCase();
    if (
      period !== "WTD" &&
      period !== "PTD" &&
      period !== "QTD" &&
      period !== "YTD"
    ) {
      throw new CopilotValidationError(
        "filters.fiscalPeriod must be one of: WTD, PTD, QTD, YTD",
      );
    }
    const asOf = assertYmd(filters.asOf, "filters.asOf");
    if (period === "WTD") {
      const startDate = startOfWeekMonday(asOf);
      return {
        current: { start: startDate, end: asOf },
        prior: {
          start: shiftWeeks(startDate, -52),
          end: shiftWeeks(asOf, -52),
        },
      };
    }
    const fiscal = await getDailyFlashFiscalBounds(BRAND_KEY, asOf);
    if (period === "PTD") {
      return {
        current: { start: fiscal.ptd.startDate, end: fiscal.ptd.endDate },
        prior: { start: fiscal.lyPtd.startDate, end: fiscal.lyPtd.endDate },
      };
    }
    if (period === "QTD") {
      return {
        current: { start: fiscal.qtd.startDate, end: fiscal.qtd.endDate },
        prior: { start: fiscal.lyQtd.startDate, end: fiscal.lyQtd.endDate },
      };
    }
    return {
      current: { start: fiscal.ytd.startDate, end: fiscal.ytd.endDate },
      prior: { start: fiscal.lyYtd.startDate, end: fiscal.lyYtd.endDate },
    };
  }

  const startDate = assertYmd(filters.startDate, "filters.startDate");
  const endDate = assertYmd(filters.endDate, "filters.endDate");
  if (endDate < startDate) {
    throw new CopilotValidationError("filters.endDate cannot be before start");
  }
  const span = diffDaysInclusive(startDate, endDate);
  const priorEnd = shiftDays(startDate, -1);
  const priorStart = shiftDays(priorEnd, -(span - 1));

  return {
    current: { start: startDate, end: endDate },
    prior: { start: priorStart, end: priorEnd },
  };
}

function resolveQuestionKind(question: string): CopilotQuestionKind {
  const q = question.toLowerCase();
  const asksStoreName =
    q.includes("store name") ||
    q.includes("storename") ||
    q.includes("display name") ||
    (q.includes("store") && q.includes("name"));
  const hasStoreKeyContext =
    q.includes("store key") || (q.includes("store") && q.includes("key"));
  if (asksStoreName && hasStoreKeyContext && extractStoreLookupKey(question)) {
    return "store_lookup";
  }

  const asksWeeklyTrend =
    q.includes("week by week") ||
    q.includes("weekly") ||
    q.includes("by week") ||
    q.includes("week-to-week") ||
    q.includes("week over week");
  const invoiceTrendItem = extractInvoiceTrendItemName(question);
  const salesOrLaborTrendContext =
    q.includes("net sales") ||
    q.includes("sales") ||
    q.includes("revenue") ||
    q.includes("labor") ||
    q.includes("labour");
  if (asksWeeklyTrend && invoiceTrendItem && !salesOrLaborTrendContext) {
    return "invoice_item_weekly_trend";
  }

  const mentionsInvoice =
    q.includes("invoice") ||
    q.includes("invoices") ||
    q.includes("supplier") ||
    q.includes("category cost");
  const mentionsExpensive =
    q.includes("expensive") ||
    q.includes("cost") ||
    q.includes("higher") ||
    q.includes("increase");
  if (mentionsInvoice && mentionsExpensive) return "invoice_expensive";

  const mentionsLabor =
    q.includes("labor") || q.includes("labour") || q.includes("staff");
  const mentionsHour =
    q.includes("hour") || q.includes("hours") || q.includes("hourly");
  const mentionsWaste =
    q.includes("waste") ||
    q.includes("overstaff") ||
    q.includes("wasted") ||
    q.includes("inefficient");
  const asksAvgLaborPay =
    mentionsLabor &&
    mentionsHour &&
    (/\b(avg|average|mean)\b/.test(q) ||
      /\b(pay|wage|rate)\b/.test(q) ||
      q.includes("cost per labor hour") ||
      q.includes("cost per hour") ||
      q.includes("per labor hour"));
  if (asksAvgLaborPay) return "store_labor_hourly_pay";
  if (mentionsLabor && (mentionsHour || mentionsWaste)) return "labor_waste";

  const asksTopStore =
    (q.includes("what store") ||
      q.includes("which store") ||
      q.includes("top store")) &&
    (q.includes("most") ||
      q.includes("highest") ||
      q.includes("top") ||
      q.includes("made"));
  const mentionsSales =
    q.includes("sales") ||
    q.includes("made") ||
    q.includes("revenue") ||
    q.includes("net sales");
  const mentionsPercent =
    q.includes("percent") ||
    q.includes("percentage") ||
    q.includes("%") ||
    q.includes("ratio");
  const asksLaborVsSalesPct =
    mentionsLabor &&
    (mentionsPercent ||
      q.includes("compared to net sales") ||
      q.includes("of net sales") ||
      q.includes("vs net sales") ||
      q.includes("versus net sales") ||
      q.includes("labor cost compared to net sales"));
  if (asksTopStore && asksLaborVsSalesPct) return "top_store_labor_pct";
  if (asksTopStore && mentionsLabor) return "top_store_labor";
  if (asksTopStore && mentionsSales) return "top_store_sales";

  const asksCompStoreCount =
    (q.includes("comp") || q.includes("comparable")) &&
    q.includes("store") &&
    (q.includes("how many") || q.includes("count") || q.includes("number of"));
  if (asksCompStoreCount) return "comp_store_count";

  const asksChecksTable =
    (q.includes("total checks") ||
      q.includes("checks") ||
      q.includes("transactions") ||
      q.includes("trans count") ||
      q.includes("trans_count") ||
      q.includes("traffic")) &&
    !mentionsLabor &&
    !mentionsInvoice &&
    !q.includes("cogs") &&
    !q.includes("food cost") &&
    !q.includes("item") &&
    !q.includes("combo") &&
    !q.includes("channel") &&
    !q.includes("rev center") &&
    !q.includes("revenue center") &&
    !q.includes("catering") &&
    !q.includes("hour");
  if (asksChecksTable) return "checks_summary";

  const asksNetSalesTable =
    (q.includes("net sales") ||
      q.includes("plum_daily_sales") ||
      q.includes("plum daily sales") ||
      /\b(sales|revenue)\b/.test(q)) &&
    !mentionsLabor &&
    !mentionsInvoice &&
    !q.includes("cogs") &&
    !q.includes("food cost") &&
    !q.includes("item") &&
    !q.includes("combo") &&
    !q.includes("channel") &&
    !q.includes("rev center") &&
    !q.includes("revenue center") &&
    !q.includes("catering") &&
    !q.includes("hour");
  if (asksNetSalesTable) return "net_sales_summary";

  return "generic";
}

function extractStoreLookupKey(question: string): number | null {
  const candidates = [
    /\bstore(?:\s+with)?\s+key\s*['"]?(\d+)['"]?/i,
    /\bstore[_\s]?key\s*[:=]?\s*['"]?(\d+)['"]?/i,
    /\bkey[^0-9]{0,20}(\d+)/i,
  ];
  for (const pattern of candidates) {
    const match = question.match(pattern);
    if (!match) continue;
    const parsed = Number.parseInt(String(match[1] ?? ""), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function extractInvoiceTrendItemName(question: string): string | null {
  const candidates = [
    /trend\s+of\s+(.+?)\s+(?:week by week|weekly|by week|week-to-week|week over week)\b/i,
    /(?:cost|spend)\s+of\s+(.+?)\s+(?:week by week|weekly|by week|week-to-week|week over week)\b/i,
    /item\s+(.+?)\s+(?:week by week|weekly|by week|week-to-week|week over week)\b/i,
  ];
  for (const pattern of candidates) {
    const match = question.match(pattern);
    const raw = String(match?.[1] ?? "").trim();
    if (!raw) continue;
    const normalized = raw
      .replace(/^['"]+|['"]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (normalized) return normalized;
  }

  const quoted = question.match(/['"]([^'"]{2,120})['"]/);
  if (quoted?.[1]) {
    return String(quoted[1]).replace(/\s+/g, " ").trim();
  }
  return null;
}

function extractLaborPayStoreSearchTerm(question: string): string | null {
  const normalized = String(question ?? "")
    .replace(/[?!.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const candidates = [
    /\b(?:what(?:'s|\s+is)?\s+)?([a-z0-9][a-z0-9\s&.'-]{1,80}?)'?s\s+(?:average|avg|mean)?\s*(?:pay|wage|rate|labor\s+cost|labour\s+cost)\b/i,
    /\b(?:for|at|in)\s+([a-z0-9][a-z0-9\s&.'-]{1,80}?)(?:\s+(?:this|current|last|prior|ytd|qtd|ptd|wtd|year|quarter|period|week)\b|$)/i,
  ];

  for (const pattern of candidates) {
    const match = normalized.match(pattern);
    const raw = String(match?.[1] ?? "").trim();
    if (!raw) continue;
    const cleaned = raw
      .replace(/^(what|is|the|a|an)\s+/i, "")
      .replace(
        /\b(avg|average|mean|pay|wage|rate|labor|labour|cost|per|hour|hours|this|current|last|prior|year|quarter|period|week|ytd|qtd|ptd|wtd)\b.*$/i,
        "",
      )
      .replace(/'s$/i, "")
      .replace(/[?!.]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (isAllScopedStoresTerm(cleaned)) return null;
    if (cleaned.length >= 2) return cleaned;
  }

  return null;
}

function extractNetSalesStoreSearchTerms(question: string): string[] {
  const normalized = String(question ?? "")
    .replace(/[?!.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const candidates = [
    /\b(?:for|at|in)\s+(.+?)(?:\s+(?:this|current|last|prior|ytd|qtd|ptd|wtd|year|quarter|period|week)\b|\s+(?:compared|compare|vs|versus)\b|$)/i,
    /\b(?:compare|show)\s+(.+?)\s+(?:net\s+sales|sales|revenue)\b/i,
  ];

  for (const pattern of candidates) {
    const match = normalized.match(pattern);
    const raw = String(match?.[1] ?? "").trim();
    if (!raw) continue;
    const cleaned = raw
      .replace(/^(all|the|these|those)\s+/i, "")
      .replace(/\b(stores|store|locations|location)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (isAllScopedStoresTerm(cleaned)) return [];

    const terms = cleaned
      .split(/\s*(?:,|&|\band\b|\bvs\b|\bversus\b)\s*/i)
      .map((term) =>
        term
          .replace(
            /\b(net\s+sales|sales|revenue|compare|compared|this|current|last|prior|year|quarter|period|week|ytd|qtd|ptd|wtd)\b/gi,
            "",
          )
          .replace(/['"]/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter((term) => term.length >= 2 && !isAllScopedStoresTerm(term))
      .slice(0, 8);
    if (terms.length > 0) return [...new Set(terms)];
  }

  return [];
}

function extractChecksStoreSearchTerms(question: string): string[] {
  return extractNetSalesStoreSearchTerms(question);
}

function isAllScopedStoresTerm(value: string): boolean {
  const normalized = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return false;
  return (
    /^(all )?(scoped |selected |accessible |available )?(stores|locations)$/.test(
      normalized,
    ) || /^(current )?scope$/.test(normalized)
  );
}

function toPgBigIntArray(storeIds: number[]): string {
  return `ARRAY[${storeIds.map((id) => Math.trunc(id)).join(",")}]::bigint[]`;
}

function sqlQuoteLiteral(value: string): string {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

function sqlLikeLiteral(value: string): string {
  return sqlQuoteLiteral(
    String(value ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "\\%")
      .replace(/_/g, "\\_"),
  );
}

function normalizeItemNameSqlExpr(columnExpr: string): string {
  return `REGEXP_REPLACE(UPPER(COALESCE(${columnExpr}, '')), '[^A-Z0-9]+', '', 'g')`;
}

function normalizeItemNameForMatch(value: string): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .trim();
}

function tokenizeItemNameForMatch(value: string): string[] {
  const tokens = String(value ?? "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return [...new Set(tokens)].slice(0, 8);
}

function normalizedStoreKeyBigintExpr(alias: string): string {
  return `
CASE
  WHEN ${alias}.store_key ~ '^[0-9]+$'
    THEN COALESCE(NULLIF(ltrim(${alias}.store_key, '0'), ''), '0')::bigint
  ELSE NULL
END
  `.trim();
}

function buildScopedStoreMapCte(
  scopedStoreKeys: number[],
  cteName = "scoped_store_map",
): string {
  const scopedArray = toPgBigIntArray(scopedStoreKeys);
  const normalizedStoreKeyExpr = normalizedStoreKeyBigintExpr("s");
  return `
${cteName} AS (
  SELECT
    s.id::bigint AS fact_store_id,
    ${normalizedStoreKeyExpr} AS store_key_num,
    s.display_name AS store_name
  FROM public.stores s
  WHERE s.brand_key = '${BRAND_KEY}'
    AND ${normalizedStoreKeyExpr} = ANY(${scopedArray})
)
  `.trim();
}

function buildInvoiceDriverSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte},
cur_sales AS (
  SELECT COALESCE(SUM(s.net_sales), 0)::numeric AS net_sales
  FROM public.plum_daily_store_sales s
  JOIN scoped_store_map sm ON sm.fact_store_id = s.store_id
  WHERE s.brand_key = '${BRAND_KEY}'
    AND s.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(s.no_data, false) = false
),
prv_sales AS (
  SELECT COALESCE(SUM(s.net_sales), 0)::numeric AS net_sales
  FROM public.plum_daily_store_sales s
  JOIN scoped_store_map sm ON sm.fact_store_id = s.store_id
  WHERE s.brand_key = '${BRAND_KEY}'
    AND s.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(s.no_data, false) = false
),
cur AS (
  SELECT
    COALESCE(NULLIF(i.cust_ing_catgry_name, ''), 'Uncategorized') AS category,
    COALESCE(NULLIF(i.item_name, ''), 'Unknown Item') AS item_name,
    COALESCE(NULLIF(inv.supplier_name, ''), 'Unknown Supplier') AS supplier_name,
    SUM(COALESCE(i.total_price, 0))::numeric AS current_invoice_spend
  FROM public.plum_daily_store_invoice_items i
  LEFT JOIN public.plum_daily_store_invoices inv
    ON inv.brand_key = i.brand_key
   AND inv.store_id = i.store_id
   AND inv.invoice_pk = i.invoice_pk
  JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
  WHERE i.brand_key = '${BRAND_KEY}'
    AND i.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(i.no_data, false) = false
  GROUP BY 1, 2, 3
),
prv AS (
  SELECT
    COALESCE(NULLIF(i.cust_ing_catgry_name, ''), 'Uncategorized') AS category,
    COALESCE(NULLIF(i.item_name, ''), 'Unknown Item') AS item_name,
    COALESCE(NULLIF(inv.supplier_name, ''), 'Unknown Supplier') AS supplier_name,
    SUM(COALESCE(i.total_price, 0))::numeric AS prior_invoice_spend
  FROM public.plum_daily_store_invoice_items i
  LEFT JOIN public.plum_daily_store_invoices inv
    ON inv.brand_key = i.brand_key
   AND inv.store_id = i.store_id
   AND inv.invoice_pk = i.invoice_pk
  JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
  WHERE i.brand_key = '${BRAND_KEY}'
    AND i.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(i.no_data, false) = false
  GROUP BY 1, 2, 3
)
SELECT
  COALESCE(cur.category, prv.category) AS category,
  COALESCE(cur.item_name, prv.item_name) AS item_name,
  COALESCE(cur.supplier_name, prv.supplier_name) AS supplier_name,
  ROUND(COALESCE(cur.current_invoice_spend, 0), 2) AS current_invoice_spend,
  ROUND(COALESCE(prv.prior_invoice_spend, 0), 2) AS prior_invoice_spend,
  ROUND(COALESCE(cur.current_invoice_spend, 0) - COALESCE(prv.prior_invoice_spend, 0), 2) AS spend_delta,
  CASE
    WHEN COALESCE(prv.prior_invoice_spend, 0) = 0 THEN NULL
    ELSE ROUND(
      ((COALESCE(cur.current_invoice_spend, 0) - COALESCE(prv.prior_invoice_spend, 0))
        / NULLIF(ABS(prv.prior_invoice_spend), 0)) * 100,
      2
    )
  END AS spend_delta_pct,
  CASE
    WHEN cur_sales.net_sales = 0 THEN NULL
    ELSE ROUND((COALESCE(cur.current_invoice_spend, 0) / cur_sales.net_sales) * 100, 2)
  END AS current_invoice_pct_net_sales,
  CASE
    WHEN prv_sales.net_sales = 0 THEN NULL
    ELSE ROUND((COALESCE(prv.prior_invoice_spend, 0) / prv_sales.net_sales) * 100, 2)
  END AS prior_invoice_pct_net_sales
FROM cur
FULL OUTER JOIN prv
  ON cur.category = prv.category
 AND cur.item_name = prv.item_name
 AND cur.supplier_name = prv.supplier_name
CROSS JOIN cur_sales
CROSS JOIN prv_sales
ORDER BY ABS(COALESCE(cur.current_invoice_spend, 0) - COALESCE(prv.prior_invoice_spend, 0)) DESC,
         COALESCE(cur.current_invoice_spend, 0) DESC
LIMIT 50
  `.trim();
}

function buildInvoiceSummarySql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte},
cur_invoice AS (
  SELECT COALESCE(SUM(i.total_price), 0)::numeric AS invoice_spend
  FROM public.plum_daily_store_invoice_items i
  JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
  WHERE i.brand_key = '${BRAND_KEY}'
    AND i.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(i.no_data, false) = false
),
cur_sales AS (
  SELECT COALESCE(SUM(s.net_sales), 0)::numeric AS net_sales
  FROM public.plum_daily_store_sales s
  JOIN scoped_store_map sm ON sm.fact_store_id = s.store_id
  WHERE s.brand_key = '${BRAND_KEY}'
    AND s.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(s.no_data, false) = false
),
prv_invoice AS (
  SELECT COALESCE(SUM(i.total_price), 0)::numeric AS invoice_spend
  FROM public.plum_daily_store_invoice_items i
  JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
  WHERE i.brand_key = '${BRAND_KEY}'
    AND i.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(i.no_data, false) = false
),
prv_sales AS (
  SELECT COALESCE(SUM(s.net_sales), 0)::numeric AS net_sales
  FROM public.plum_daily_store_sales s
  JOIN scoped_store_map sm ON sm.fact_store_id = s.store_id
  WHERE s.brand_key = '${BRAND_KEY}'
    AND s.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(s.no_data, false) = false
)
SELECT
  ROUND(cur_invoice.invoice_spend, 2) AS current_invoice_spend,
  ROUND(cur_sales.net_sales, 2) AS current_net_sales,
  CASE
    WHEN cur_sales.net_sales = 0 THEN NULL
    ELSE ROUND((cur_invoice.invoice_spend / cur_sales.net_sales) * 100, 2)
  END AS current_invoice_pct_net_sales,
  ROUND(prv_invoice.invoice_spend, 2) AS prior_invoice_spend,
  ROUND(prv_sales.net_sales, 2) AS prior_net_sales,
  CASE
    WHEN prv_sales.net_sales = 0 THEN NULL
    ELSE ROUND((prv_invoice.invoice_spend / prv_sales.net_sales) * 100, 2)
  END AS prior_invoice_pct_net_sales
FROM cur_invoice
CROSS JOIN cur_sales
CROSS JOIN prv_invoice
CROSS JOIN prv_sales
  `.trim();
}

function buildInvoiceItemWeeklyTrendSql(input: {
  scopedStoreKeys: number[];
  window: CopilotComparisonWindow;
  itemName: string;
  storeKey?: number | null;
}): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(input.scopedStoreKeys);
  const targetNorm = normalizeItemNameForMatch(input.itemName);
  const quotedTargetNorm = sqlQuoteLiteral(targetNorm);
  const itemNormExpr = normalizeItemNameSqlExpr("i.item_name");
  const storeKeyFilter =
    Number.isFinite(input.storeKey ?? NaN) && (input.storeKey ?? 0) > 0
      ? `\n  AND sm.store_key_num = ${Math.trunc(input.storeKey as number)}::bigint`
      : "";
  return `
WITH ${scopedStoreMapCte}
SELECT
  date_trunc('week', i.business_date)::date AS week_start,
  ROUND(SUM(COALESCE(i.total_price, 0))::numeric, 2) AS spend,
  COUNT(*)::int AS line_count,
  CASE
    WHEN COUNT(*) = 0 THEN NULL
    ELSE ROUND((SUM(COALESCE(i.total_price, 0)) / COUNT(*))::numeric, 2)
  END AS avg_line_spend
FROM public.plum_daily_store_invoice_items i
JOIN scoped_store_map sm
  ON sm.fact_store_id = i.store_id
WHERE i.brand_key = '${BRAND_KEY}'
  AND i.business_date BETWEEN '${input.window.current.start}'::date AND '${input.window.current.end}'::date
  AND COALESCE(i.no_data, false) = false
  AND ${itemNormExpr} = ${quotedTargetNorm}${storeKeyFilter}
GROUP BY 1
ORDER BY 1 ASC
  `.trim();
}

function buildInvoiceItemLikelyCandidatesSql(input: {
  scopedStoreKeys: number[];
  window: CopilotComparisonWindow;
  itemName: string;
  storeKey?: number | null;
}): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(input.scopedStoreKeys);
  const targetNorm = normalizeItemNameForMatch(input.itemName);
  const targetNormSql = sqlQuoteLiteral(targetNorm);
  const tokens = tokenizeItemNameForMatch(input.itemName);
  const itemNormExpr = normalizeItemNameSqlExpr("i.item_name");
  const storeKeyFilter =
    Number.isFinite(input.storeKey ?? NaN) && (input.storeKey ?? 0) > 0
      ? `\n    AND sm.store_key_num = ${Math.trunc(input.storeKey as number)}::bigint`
      : "";

  const tokenHitExpr =
    tokens.length > 0
      ? tokens
          .map(
            (tok) =>
              `CASE WHEN item_name_norm LIKE '%' || ${sqlQuoteLiteral(tok)} || '%' THEN 1 ELSE 0 END`,
          )
          .join(" + ")
      : "0";

  const tokenFilterExpr =
    tokens.length > 0
      ? tokens
          .map(
            (tok) =>
              `item_name_norm LIKE '%' || ${sqlQuoteLiteral(tok)} || '%'`,
          )
          .join(" OR ")
      : "";

  return `
WITH ${scopedStoreMapCte},
base AS (
  SELECT
    COALESCE(NULLIF(i.item_name, ''), 'Unknown Item') AS item_name,
    ${itemNormExpr} AS item_name_norm,
    COALESCE(i.total_price, 0)::numeric AS total_price
  FROM public.plum_daily_store_invoice_items i
  JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
  WHERE i.brand_key = '${BRAND_KEY}'
    AND i.business_date BETWEEN '${input.window.current.start}'::date AND '${input.window.current.end}'::date
    AND COALESCE(i.no_data, false) = false${storeKeyFilter}
),
scored AS (
  SELECT
    item_name,
    item_name_norm,
    ROUND(SUM(total_price), 2) AS total_spend,
    COUNT(*)::int AS line_count,
    (
      CASE WHEN item_name_norm = ${targetNormSql} THEN 100 ELSE 0 END +
      CASE WHEN item_name_norm LIKE '%' || ${targetNormSql} || '%' THEN 30 ELSE 0 END +
      CASE WHEN ${targetNormSql} LIKE '%' || item_name_norm || '%' THEN 15 ELSE 0 END +
      ((${tokenHitExpr}) * 5)
    )::int AS match_score
  FROM base
  GROUP BY item_name, item_name_norm
)
SELECT
  item_name,
  item_name_norm,
  total_spend,
  line_count,
  match_score
FROM scored
WHERE match_score > 0
  ${tokenFilterExpr ? `AND (${tokenFilterExpr})` : ""}
ORDER BY match_score DESC, total_spend DESC, line_count DESC, item_name ASC
LIMIT 10
  `.trim();
}

function buildInvoiceItemWeeklyTrendForCandidateNormsSql(input: {
  scopedStoreKeys: number[];
  window: CopilotComparisonWindow;
  candidateNorms: string[];
  storeKey?: number | null;
}): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(input.scopedStoreKeys);
  const itemNormExpr = normalizeItemNameSqlExpr("i.item_name");
  const normArray =
    input.candidateNorms.length > 0
      ? input.candidateNorms.map((v) => sqlQuoteLiteral(v)).join(",")
      : sqlQuoteLiteral("__NO_MATCH__");
  const storeKeyFilter =
    Number.isFinite(input.storeKey ?? NaN) && (input.storeKey ?? 0) > 0
      ? `\n  AND sm.store_key_num = ${Math.trunc(input.storeKey as number)}::bigint`
      : "";

  return `
WITH ${scopedStoreMapCte},
candidate_norms AS (
  SELECT UNNEST(ARRAY[${normArray}]::text[]) AS item_name_norm
)
SELECT
  date_trunc('week', i.business_date)::date AS week_start,
  COALESCE(NULLIF(i.item_name, ''), 'Unknown Item') AS item_name,
  ROUND(SUM(COALESCE(i.total_price, 0))::numeric, 2) AS spend,
  COUNT(*)::int AS line_count
FROM public.plum_daily_store_invoice_items i
JOIN scoped_store_map sm ON sm.fact_store_id = i.store_id
JOIN candidate_norms cn ON cn.item_name_norm = ${itemNormExpr}
WHERE i.brand_key = '${BRAND_KEY}'
  AND i.business_date BETWEEN '${input.window.current.start}'::date AND '${input.window.current.end}'::date
  AND COALESCE(i.no_data, false) = false${storeKeyFilter}
GROUP BY 1, 2
ORDER BY 1 ASC, spend DESC, item_name ASC
  `.trim();
}

function buildLaborWasteSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte}
SELECT
  l.hour_index AS hour_of_day,
  ROUND(SUM(COALESCE(l.labor_hours, 0)), 2) AS labor_hours,
  ROUND(SUM(COALESCE(l.ideal_hours, 0)), 2) AS ideal_hours,
  ROUND(SUM(GREATEST(COALESCE(l.labor_hours, 0) - COALESCE(l.ideal_hours, 0), 0)), 2) AS waste_hours,
  ROUND(SUM(COALESCE(l.labor_cost, 0)), 2) AS labor_cost,
  ROUND((SUM(COALESCE(l.sales_cents, 0)) / 100.0)::numeric, 2) AS net_sales,
  CASE
    WHEN SUM(COALESCE(l.sales_cents, 0)) = 0 THEN NULL
    ELSE ROUND(
      (SUM(COALESCE(l.labor_cost, 0)) / NULLIF((SUM(COALESCE(l.sales_cents, 0)) / 100.0), 0)) * 100,
      2
    )
  END AS labor_pct_net_sales
FROM public.plum_hourly_store_labor l
JOIN scoped_store_map sm ON sm.fact_store_id = l.store_id
WHERE l.brand_key = '${BRAND_KEY}'
  AND l.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
  AND COALESCE(l.no_data, false) = false
GROUP BY l.hour_index
ORDER BY waste_hours DESC, l.hour_index ASC
LIMIT 24
  `.trim();
}

function buildTopStoreSalesSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte}
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  ROUND(SUM(COALESCE(d.net_sales, 0))::numeric, 2) AS total_net_sales
FROM public.plum_daily_store_sales d
JOIN scoped_store_map sm
  ON sm.fact_store_id = d.store_id
WHERE d.brand_key = '${BRAND_KEY}'
  AND d.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
  AND COALESCE(d.no_data, false) = false
GROUP BY sm.store_key_num, COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text))
ORDER BY total_net_sales DESC, sm.store_key_num ASC
LIMIT 10
  `.trim();
}

function buildNetSalesSummarySql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
  storeSearchTerms: string[] = [],
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  const storeTermConditions = storeSearchTerms.map((term) => {
    const numericTerm = Number.parseInt(term, 10);
    const storeKeyMatch =
      Number.isFinite(numericTerm) && numericTerm > 0
        ? `sm.store_key_num = ${Math.trunc(numericTerm)}::bigint`
        : "false";
    return `(${storeKeyMatch} OR LOWER(COALESCE(sm.store_name, '')) LIKE '%' || LOWER(${sqlLikeLiteral(term)}) || '%' ESCAPE '\\')`;
  });
  const whereConditions = [
    storeTermConditions.length > 0
      ? `(${storeTermConditions.join(" OR ")})`
      : "",
    `(COALESCE(cur.net_sales, 0) <> 0
    OR COALESCE(prv.net_sales, 0) <> 0
    OR COALESCE(cur.checks, 0) > 0
    OR COALESCE(prv.checks, 0) > 0)`,
  ].filter(Boolean);
  const whereClause =
    whereConditions.length > 0
      ? `WHERE ${whereConditions.join("\n  AND ")}`
      : "";

  return `
WITH ${scopedStoreMapCte},
cur AS (
  SELECT
    d.store_id::bigint AS store_id,
    SUM(COALESCE(d.net_sales, 0))::numeric AS net_sales,
    SUM(COALESCE(d.trans_count, 0))::bigint AS checks,
    MIN(d.business_date)::text AS first_sales_date,
    MAX(d.business_date)::text AS last_sales_date
  FROM public.plum_daily_store_sales d
  JOIN scoped_store_map sm
    ON sm.fact_store_id = d.store_id
  WHERE d.brand_key = '${BRAND_KEY}'
    AND d.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(d.no_data, false) = false
  GROUP BY d.store_id
),
prv AS (
  SELECT
    d.store_id::bigint AS store_id,
    SUM(COALESCE(d.net_sales, 0))::numeric AS net_sales,
    SUM(COALESCE(d.trans_count, 0))::bigint AS checks,
    MIN(d.business_date)::text AS prior_first_sales_date,
    MAX(d.business_date)::text AS prior_last_sales_date
  FROM public.plum_daily_store_sales d
  JOIN scoped_store_map sm
    ON sm.fact_store_id = d.store_id
  WHERE d.brand_key = '${BRAND_KEY}'
    AND d.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(d.no_data, false) = false
  GROUP BY d.store_id
)
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  ROUND(COALESCE(cur.net_sales, 0), 2) AS net_sales,
  ROUND(COALESCE(prv.net_sales, 0), 2) AS prior_net_sales,
  ROUND(COALESCE(cur.net_sales, 0) - COALESCE(prv.net_sales, 0), 2) AS net_sales_delta,
  CASE
    WHEN COALESCE(prv.net_sales, 0) = 0 THEN NULL
    ELSE ROUND(
      ((COALESCE(cur.net_sales, 0) - COALESCE(prv.net_sales, 0)) / NULLIF(ABS(prv.net_sales), 0)) * 100,
      2
    )
  END AS net_sales_delta_pct,
  COALESCE(cur.checks, 0)::bigint AS checks,
  COALESCE(prv.checks, 0)::bigint AS prior_checks,
  CASE
    WHEN COALESCE(cur.checks, 0) = 0 THEN NULL
    ELSE ROUND((COALESCE(cur.net_sales, 0) / NULLIF(cur.checks, 0))::numeric, 2)
  END AS avg_ticket,
  CASE
    WHEN COALESCE(prv.checks, 0) = 0 THEN NULL
    ELSE ROUND((COALESCE(prv.net_sales, 0) / NULLIF(prv.checks, 0))::numeric, 2)
  END AS prior_avg_ticket,
  cur.first_sales_date,
  cur.last_sales_date,
  prv.prior_first_sales_date,
  prv.prior_last_sales_date
FROM scoped_store_map sm
LEFT JOIN cur ON cur.store_id = sm.fact_store_id
LEFT JOIN prv ON prv.store_id = sm.fact_store_id
${whereClause}
ORDER BY net_sales DESC, prior_net_sales DESC, sm.store_key_num ASC
LIMIT 100
  `.trim();
}

function buildChecksSummarySql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
  storeSearchTerms: string[] = [],
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  const storeTermConditions = storeSearchTerms.map((term) => {
    const numericTerm = Number.parseInt(term, 10);
    const storeKeyMatch =
      Number.isFinite(numericTerm) && numericTerm > 0
        ? `sm.store_key_num = ${Math.trunc(numericTerm)}::bigint`
        : "false";
    return `(${storeKeyMatch} OR LOWER(COALESCE(sm.store_name, '')) LIKE '%' || LOWER(${sqlLikeLiteral(term)}) || '%' ESCAPE '\\')`;
  });
  const whereConditions = [
    storeTermConditions.length > 0
      ? `(${storeTermConditions.join(" OR ")})`
      : "",
    `(COALESCE(cur.checks, 0) > 0 OR COALESCE(prv.checks, 0) > 0)`,
  ].filter(Boolean);
  const whereClause =
    whereConditions.length > 0
      ? `WHERE ${whereConditions.join("\n  AND ")}`
      : "";

  return `
WITH ${scopedStoreMapCte},
cur AS (
  SELECT
    d.store_id::bigint AS store_id,
    SUM(COALESCE(d.trans_count, 0))::bigint AS checks,
    SUM(COALESCE(d.net_sales, 0))::numeric AS net_sales,
    MIN(d.business_date)::text AS first_sales_date,
    MAX(d.business_date)::text AS last_sales_date
  FROM public.plum_daily_store_sales d
  JOIN scoped_store_map sm
    ON sm.fact_store_id = d.store_id
  WHERE d.brand_key = '${BRAND_KEY}'
    AND d.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(d.no_data, false) = false
  GROUP BY d.store_id
),
prv AS (
  SELECT
    d.store_id::bigint AS store_id,
    SUM(COALESCE(d.trans_count, 0))::bigint AS checks,
    SUM(COALESCE(d.net_sales, 0))::numeric AS net_sales,
    MIN(d.business_date)::text AS prior_first_sales_date,
    MAX(d.business_date)::text AS prior_last_sales_date
  FROM public.plum_daily_store_sales d
  JOIN scoped_store_map sm
    ON sm.fact_store_id = d.store_id
  WHERE d.brand_key = '${BRAND_KEY}'
    AND d.business_date BETWEEN '${window.prior.start}'::date AND '${window.prior.end}'::date
    AND COALESCE(d.no_data, false) = false
  GROUP BY d.store_id
)
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  COALESCE(cur.checks, 0)::bigint AS checks,
  COALESCE(prv.checks, 0)::bigint AS prior_checks,
  (COALESCE(cur.checks, 0) - COALESCE(prv.checks, 0))::bigint AS checks_delta,
  CASE
    WHEN COALESCE(prv.checks, 0) = 0 THEN NULL
    ELSE ROUND(
      ((COALESCE(cur.checks, 0) - COALESCE(prv.checks, 0))::numeric / NULLIF(ABS(prv.checks), 0)) * 100,
      2
    )
  END AS checks_delta_pct,
  ROUND(COALESCE(cur.net_sales, 0), 2) AS net_sales,
  ROUND(COALESCE(prv.net_sales, 0), 2) AS prior_net_sales,
  CASE
    WHEN COALESCE(cur.checks, 0) = 0 THEN NULL
    ELSE ROUND((COALESCE(cur.net_sales, 0) / NULLIF(cur.checks, 0))::numeric, 2)
  END AS avg_ticket,
  CASE
    WHEN COALESCE(prv.checks, 0) = 0 THEN NULL
    ELSE ROUND((COALESCE(prv.net_sales, 0) / NULLIF(prv.checks, 0))::numeric, 2)
  END AS prior_avg_ticket,
  cur.first_sales_date,
  cur.last_sales_date,
  prv.prior_first_sales_date,
  prv.prior_last_sales_date
FROM scoped_store_map sm
LEFT JOIN cur ON cur.store_id = sm.fact_store_id
LEFT JOIN prv ON prv.store_id = sm.fact_store_id
${whereClause}
ORDER BY checks DESC, prior_checks DESC, sm.store_key_num ASC
LIMIT 100
  `.trim();
}

function buildTopStoreLaborSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte}
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  ROUND(SUM(COALESCE(l.labor_cost, 0))::numeric, 2) AS total_labor_cost,
  ROUND(SUM(COALESCE(l.labor_hours, 0))::numeric, 2) AS total_labor_hours
FROM public.plum_daily_store_labor l
JOIN scoped_store_map sm
  ON sm.fact_store_id = l.store_id
WHERE l.brand_key = '${BRAND_KEY}'
  AND l.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
  AND COALESCE(l.no_data, false) = false
GROUP BY sm.store_key_num, COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text))
ORDER BY total_labor_cost DESC, sm.store_key_num ASC
LIMIT 10
  `.trim();
}

function buildTopStoreLaborPctSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte},
labor_by_store AS (
  SELECT
    l.store_id::bigint AS store_id,
    SUM(COALESCE(l.labor_cost, 0))::numeric AS total_labor_cost,
    SUM(COALESCE(l.labor_hours, 0))::numeric AS total_labor_hours
  FROM public.plum_daily_store_labor l
  JOIN scoped_store_map sm ON sm.fact_store_id = l.store_id
  WHERE l.brand_key = '${BRAND_KEY}'
    AND l.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(l.no_data, false) = false
  GROUP BY l.store_id
),
sales_by_store AS (
  SELECT
    s.store_id::bigint AS store_id,
    SUM(COALESCE(s.net_sales, 0))::numeric AS total_net_sales
  FROM public.plum_daily_store_sales s
  JOIN scoped_store_map sm ON sm.fact_store_id = s.store_id
  WHERE s.brand_key = '${BRAND_KEY}'
    AND s.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
    AND COALESCE(s.no_data, false) = false
  GROUP BY s.store_id
)
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  ROUND(COALESCE(lb.total_labor_cost, 0), 2) AS total_labor_cost,
  ROUND(COALESCE(sb.total_net_sales, 0), 2) AS total_net_sales,
  CASE
    WHEN COALESCE(sb.total_net_sales, 0) = 0 THEN NULL
    ELSE ROUND((COALESCE(lb.total_labor_cost, 0) / NULLIF(sb.total_net_sales, 0)) * 100, 2)
  END AS labor_pct_net_sales,
  ROUND(COALESCE(lb.total_labor_hours, 0), 2) AS total_labor_hours
FROM scoped_store_map sm
LEFT JOIN labor_by_store lb ON lb.store_id = sm.fact_store_id
LEFT JOIN sales_by_store sb ON sb.store_id = sm.fact_store_id
WHERE COALESCE(lb.total_labor_cost, 0) > 0
   OR COALESCE(sb.total_net_sales, 0) > 0
ORDER BY labor_pct_net_sales DESC NULLS LAST, total_labor_cost DESC, sm.store_key_num ASC
LIMIT 10
  `.trim();
}

function buildStoreLaborHourlyPaySql(input: {
  scopedStoreKeys: number[];
  window: CopilotComparisonWindow;
  storeSearchTerm: string | null;
}): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(input.scopedStoreKeys);
  const storeNameFilter = input.storeSearchTerm
    ? `
WHERE LOWER(COALESCE(sm.store_name, '')) LIKE '%' || LOWER(${sqlLikeLiteral(input.storeSearchTerm)}) || '%' ESCAPE '\\'
`
    : "";
  const havingClause = input.storeSearchTerm
    ? ""
    : `
HAVING COALESCE(SUM(l.labor_cost), 0) > 0
    OR COALESCE(SUM(l.labor_hours), 0) > 0
`;

  return `
WITH ${scopedStoreMapCte}
SELECT
  sm.store_key_num AS store_key,
  COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text)) AS store_name,
  ROUND(COALESCE(SUM(l.labor_cost), 0)::numeric, 2) AS total_labor_cost,
  ROUND(COALESCE(SUM(l.labor_hours), 0)::numeric, 2) AS total_labor_hours,
  CASE
    WHEN COALESCE(SUM(l.labor_hours), 0) = 0 THEN NULL
    ELSE ROUND(
      (COALESCE(SUM(l.labor_cost), 0) / NULLIF(COALESCE(SUM(l.labor_hours), 0), 0))::numeric,
      2
    )
  END AS avg_pay_per_labor_hour
FROM scoped_store_map sm
LEFT JOIN public.plum_daily_store_labor l
  ON l.store_id = sm.fact_store_id
 AND l.brand_key = '${BRAND_KEY}'
 AND l.business_date BETWEEN '${input.window.current.start}'::date AND '${input.window.current.end}'::date
 AND COALESCE(l.no_data, false) = false
${storeNameFilter}GROUP BY sm.store_key_num, COALESCE(sm.store_name, CONCAT('Store ', sm.store_key_num::text))
${havingClause}ORDER BY avg_pay_per_labor_hour DESC NULLS LAST, total_labor_cost DESC, sm.store_key_num ASC
LIMIT ${input.storeSearchTerm ? 10 : 25}
  `.trim();
}

function buildCompStoreCountSql(scopedStoreKeys: number[]): string {
  const storeArray = toPgBigIntArray(scopedStoreKeys);
  const normalizedStoreKeyExpr = normalizedStoreKeyBigintExpr("s");
  return `
SELECT
  COUNT(*)::bigint AS comp_store_count
FROM public.stores s
WHERE s.brand_key = '${BRAND_KEY}'
  AND s.is_active = true
  AND s.comp = true
  AND ${normalizedStoreKeyExpr} = ANY(${storeArray})
  `.trim();
}

function buildStoreLookupSql(storeIds: number[], storeKeyNum: number): string {
  const storeArray = toPgBigIntArray(storeIds);
  const normalizedStoreKeyExpr = normalizedStoreKeyBigintExpr("s");
  return `
SELECT
  s.brand_key,
  s.store_key,
  s.display_name AS store_name,
  s.id AS internal_store_id,
  s.is_active
FROM public.stores s
WHERE s.brand_key = '${BRAND_KEY}'
  AND ${normalizedStoreKeyExpr} = ${Math.trunc(storeKeyNum)}::bigint
  AND ${normalizedStoreKeyExpr} = ANY(${storeArray})
LIMIT 1
  `.trim();
}

function buildGenericFallbackSql(
  scopedStoreKeys: number[],
  window: CopilotComparisonWindow,
): string {
  const scopedStoreMapCte = buildScopedStoreMapCte(scopedStoreKeys);
  return `
WITH ${scopedStoreMapCte}
SELECT
  sm.store_name AS store_name,
  sm.store_key_num AS store_key,
  d.business_date,
  ROUND(SUM(COALESCE(d.net_sales, 0))::numeric, 2) AS net_sales,
  SUM(COALESCE(d.trans_count, 0))::bigint AS checks,
  CASE
    WHEN SUM(COALESCE(d.trans_count, 0)) = 0 THEN NULL
    ELSE ROUND(
      (SUM(COALESCE(d.net_sales, 0)) / NULLIF(SUM(COALESCE(d.trans_count, 0)), 0))::numeric,
      2
    )
  END AS avg_ticket
FROM public.plum_daily_store_sales d
JOIN scoped_store_map sm
  ON sm.fact_store_id = d.store_id
WHERE d.brand_key = '${BRAND_KEY}'
  AND d.business_date BETWEEN '${window.current.start}'::date AND '${window.current.end}'::date
  AND COALESCE(d.no_data, false) = false
GROUP BY sm.store_name, sm.store_key_num, d.business_date
ORDER BY d.business_date DESC, net_sales DESC
LIMIT 100
  `.trim();
}

function findTableRefs(sql: string): string[] {
  const matches = sql.match(/\b(?:public|serving)\.[a-zA-Z_][a-zA-Z0-9_]*\b/g);
  if (!matches) return [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

function normalizeAllowlistedTableRefs(sql: string): string {
  return sql.replace(
    /\b(from|join)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/gi,
    (raw, keyword: string, tableName: string) => {
      if (tableName.includes(".")) return raw;
      const mapped = ALLOWLISTED_SHORT_TO_FULL_TABLE[tableName.toLowerCase()];
      if (!mapped) return raw;
      return `${keyword} ${mapped}`;
    },
  );
}

function normalizeLegacyNetSalesTableRefs(sql: string): string {
  return sql.replace(
    /\bpublic\.plum_daily_sales\b/gi,
    "public.plum_daily_store_sales",
  );
}

function normalizeCommonStoreColumnRefs(sql: string): string {
  let out = sql;
  // Only normalize explicit table references to avoid mutating similarly named aliases
  // from unrelated tables in other CTE scopes.
  out = out.replace(
    /\bpublic\.stores\.store_id\b/gi,
    "public.stores.store_key",
  );
  out = out.replace(/\bstores\.store_id\b/gi, "stores.store_key");
  out = out.replace(
    /\bpublic\.stores\."store_id"\b/gi,
    "public.stores.store_key",
  );
  out = out.replace(/\bstores\."store_id"\b/gi, "stores.store_key");
  out = out.replace(
    /\bpublic\.stores\.store_name\b/gi,
    "public.stores.display_name",
  );
  out = out.replace(/\bstores\.store_name\b/gi, "stores.display_name");
  out = out.replace(
    /\bpublic\.stores\."store_name"\b/gi,
    "public.stores.display_name",
  );
  out = out.replace(/\bstores\."store_name"\b/gi, "stores.display_name");

  return out;
}

function normalizeSqlForExecution(sql: string): string {
  // Model outputs commonly include a trailing semicolon; strip it safely.
  return String(sql ?? "")
    .trim()
    .replace(/;\s*$/g, "")
    .trim();
}

function assertReadonlySafeSql(sql: string): void {
  const trimmed = sql.trim();
  if (!trimmed) throw new CopilotValidationError("SQL cannot be empty");
  if (!/^(select|with)\b/i.test(trimmed)) {
    throw new CopilotValidationError("Only SELECT SQL is allowed");
  }
  if (trimmed.includes(";")) {
    throw new CopilotValidationError("Semicolons are not allowed");
  }

  const forbidden =
    /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|comment|vacuum|analyze|refresh|call|do|copy)\b/i;
  if (forbidden.test(trimmed)) {
    throw new CopilotValidationError("SQL contains blocked operation keyword");
  }

  const refs = findTableRefs(trimmed);
  if (refs.length === 0) {
    throw new CopilotValidationError(
      "SQL must reference at least one fully-qualified allowlisted table",
    );
  }

  const allow = new Set(ALLOWLISTED_TABLES);
  const disallowed = refs.filter((ref) => !allow.has(ref));
  if (disallowed.length > 0) {
    throw new CopilotValidationError(
      `SQL references disallowed tables: ${disallowed.join(", ")}`,
    );
  }
}

async function runReadonlyQuery(sql: string): Promise<{
  executedSql: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  durationMs: number;
}> {
  const executedSql = normalizeSqlForExecution(
    normalizeCommonStoreColumnRefs(
      normalizeAllowlistedTableRefs(normalizeLegacyNetSalesTableRefs(sql)),
    ),
  );
  assertReadonlySafeSql(executedSql);
  const wrappedSql = `SELECT * FROM (${executedSql}) aiq LIMIT ${Math.max(
    1,
    Number.isFinite(MAX_ROWS) ? MAX_ROWS : 200,
  )}`;

  const start = Date.now();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SET LOCAL statement_timeout = '${Math.max(1000, QUERY_TIMEOUT_MS)}ms'`,
    );
    const result = await client.query(wrappedSql);
    await client.query("COMMIT");
    const durationMs = Date.now() - start;

    return {
      executedSql,
      columns:
        result.fields?.map((f) => f.name) ??
        (result.rows.length > 0 ? Object.keys(result.rows[0]) : []),
      rows: result.rows as Array<Record<string, unknown>>,
      rowCount: result.rowCount ?? result.rows.length,
      durationMs,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function toNum(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = String(value ?? "").trim();
  const isAccountingNegative = /^\(.*\)$/.test(raw);
  const cleaned = raw.replace(/[,$\s]/g, "").replace(/^\((.*)\)$/, "$1");
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  return isAccountingNegative ? -parsed : parsed;
}

function formatMoney(value: number | null): string {
  if (value === null) return "N/A";
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

function formatPct(value: number | null): string {
  if (value === null) return "N/A";
  return `${value.toFixed(2)}%`;
}

function fallbackSummary(input: {
  question: string;
  rows: Array<Record<string, unknown>>;
  kind: CopilotQuestionKind;
  invoiceSummaryRow?: Record<string, unknown> | null;
  storeLookupKey?: number | null;
  invoiceTrendItemName?: string | null;
  invoiceTrendStoreKey?: number | null;
  invoiceTrendMatchMode?: "exact" | "likely" | "none";
  invoiceTrendLikelyMatches?: Array<Record<string, unknown>>;
  laborPayStoreSearchTerm?: string | null;
  netSalesStoreSearchTerms?: string[];
  checksStoreSearchTerms?: string[];
}): AiCopilotSummary {
  if (input.kind === "invoice_expensive") {
    const summary = input.invoiceSummaryRow ?? null;
    const currentPct = toNum(summary?.current_invoice_pct_net_sales);
    const priorPct = toNum(summary?.prior_invoice_pct_net_sales);
    const top = input.rows[0] ?? null;
    const topLabel = top
      ? `${String(top.category ?? "Unknown")} / ${String(top.item_name ?? "Unknown")} / ${String(top.supplier_name ?? "Unknown")}`
      : "No major driver found";

    return {
      answer: `Invoice spend was ${formatPct(currentPct)} of net sales in the current period vs ${formatPct(priorPct)} in the comparison period.`,
      insights: [
        `Top cost driver: ${topLabel}`,
        `Current invoice spend: ${formatMoney(toNum(summary?.current_invoice_spend))}; Prior invoice spend: ${formatMoney(toNum(summary?.prior_invoice_spend))}`,
      ],
      followUps: [
        "Show this split by store",
        "Show only top 10 suppliers by spend delta",
        "Show invoice categories with the highest % of net sales",
      ],
    };
  }

  if (input.kind === "labor_waste") {
    const top = input.rows[0] ?? null;
    const hour = top ? String(top.hour_of_day ?? "-") : "-";
    const wasteHours = top ? toNum(top.waste_hours) : null;
    return {
      answer: `Top labor waste hour was ${hour}:00 with ${wasteHours?.toFixed(2) ?? "0.00"} excess hours above ideal.`,
      insights: [
        "Hours are ranked by positive gap between actual and ideal labor hours.",
        "Use this to tighten schedules in low-sales windows with high waste.",
      ],
      followUps: [
        "Compare waste hours by store",
        "Show labor waste trend by day of week",
        "Show hours with highest labor % of net sales",
      ],
    };
  }

  if (input.kind === "store_labor_hourly_pay") {
    const isSingleStoreQuery = Boolean(input.laborPayStoreSearchTerm);
    const row = input.rows[0] ?? null;
    const storeName = String(row?.store_name ?? "that store").trim();
    const avgPay = toNum(row?.avg_pay_per_labor_hour);
    const totalLaborCost = toNum(row?.total_labor_cost);
    const totalLaborHours = toNum(row?.total_labor_hours);
    const formattedHours =
      totalLaborHours === null
        ? "N/A"
        : totalLaborHours.toLocaleString("en-US", {
            maximumFractionDigits: 2,
          });

    if (!row) {
      return {
        answer: isSingleStoreQuery
          ? "I couldn't find labor rows for that store in the selected period."
          : "I couldn't find labor rows for the scoped stores in the selected period.",
        insights: [
          "Average pay per labor hour is calculated as total labor cost divided by total labor hours.",
          isSingleStoreQuery
            ? "This can be empty if the store name did not match the accessible store list or labor is missing for the period."
            : "This can be empty if labor is missing for the selected period or scoped stores.",
        ],
        followUps: [
          isSingleStoreQuery
            ? "List matching stores by name"
            : "Show scoped stores with any labor records",
          "Show labor cost and labor hours by store",
          "Try the same question with a store key",
        ],
      };
    }

    if (!isSingleStoreQuery && input.rows.length > 1) {
      return {
        answer: `Showing average pay per labor hour for ${input.rows.length.toLocaleString("en-US")} scoped stores. Highest in the returned set is ${storeName} at ${formatMoney(avgPay)}.`,
        insights: [
          `Top row calculation: ${formatMoney(totalLaborCost)} total labor cost / ${formattedHours} labor hours.`,
          "Average pay per labor hour is calculated as total labor cost divided by total labor hours.",
          "Rows are ranked by average pay per labor hour, then total labor cost.",
        ],
        followUps: [
          "Show this by region",
          "Compare average pay per labor hour to labor % of net sales",
          "Show labor cost and labor hours by week",
        ],
      };
    }

    return {
      answer:
        avgPay === null
          ? `No average pay per labor hour is available for ${storeName} because total labor hours are zero or missing.`
          : `${storeName}'s average pay per labor hour was ${formatMoney(avgPay)}.`,
      insights: [
        `Calculation: ${formatMoney(totalLaborCost)} total labor cost / ${formattedHours} labor hours.`,
        "Uses public.plum_daily_store_labor labor_cost and labor_hours for the inferred period.",
      ],
      followUps: [
        `Show ${storeName}'s labor cost by week`,
        `Compare ${storeName}'s labor hours vs ideal hours`,
        "Show average pay per labor hour for all scoped stores",
      ],
    };
  }

  if (input.kind === "net_sales_summary") {
    const totalNetSales = input.rows.reduce(
      (sum, row) => sum + (toNum(row?.net_sales) ?? 0),
      0,
    );
    const totalPriorNetSales = input.rows.reduce(
      (sum, row) => sum + (toNum(row?.prior_net_sales) ?? 0),
      0,
    );
    const totalDelta = totalNetSales - totalPriorNetSales;
    const totalDeltaPct =
      totalPriorNetSales === 0
        ? null
        : (totalDelta / Math.abs(totalPriorNetSales)) * 100;
    const totalChecks = input.rows.reduce(
      (sum, row) => sum + (toNum(row?.checks) ?? 0),
      0,
    );
    const avgTicket = totalChecks > 0 ? totalNetSales / totalChecks : null;
    const scopeLabel =
      input.netSalesStoreSearchTerms &&
      input.netSalesStoreSearchTerms.length > 0
        ? input.netSalesStoreSearchTerms.join(" + ")
        : `${input.rows.length.toLocaleString("en-US")} scoped stores`;

    return {
      answer:
        input.rows.length > 0
          ? `Returned Plum daily net sales for ${scopeLabel}: ${formatMoney(totalNetSales)} vs ${formatMoney(totalPriorNetSales)} last year (${formatMoney(totalDelta)}, ${formatPct(totalDeltaPct)}).`
          : "No Plum daily net sales rows matched the selected stores and period.",
      insights: [
        "Source: public.plum_daily_store_sales.net_sales for both current and prior-year comparison windows.",
        `Checks from public.plum_daily_store_sales.trans_count: ${Math.trunc(totalChecks).toLocaleString("en-US")}.`,
        `Average ticket: ${formatMoney(avgTicket)}.`,
      ],
      followUps: [
        "Show the same net sales table for WTD",
        "Compare these stores to last year",
        "Show net sales by day instead of by store",
      ],
    };
  }

  if (input.kind === "checks_summary") {
    const totalChecks = input.rows.reduce(
      (sum, row) => sum + (toNum(row?.checks) ?? 0),
      0,
    );
    const totalPriorChecks = input.rows.reduce(
      (sum, row) => sum + (toNum(row?.prior_checks) ?? 0),
      0,
    );
    const totalDelta = totalChecks - totalPriorChecks;
    const totalDeltaPct =
      totalPriorChecks === 0
        ? null
        : (totalDelta / Math.abs(totalPriorChecks)) * 100;
    const scopeLabel =
      input.checksStoreSearchTerms && input.checksStoreSearchTerms.length > 0
        ? input.checksStoreSearchTerms.join(" + ")
        : `${input.rows.length.toLocaleString("en-US")} scoped stores`;

    return {
      answer:
        input.rows.length > 0
          ? `Returned Plum daily total checks for ${scopeLabel}: ${Math.trunc(totalChecks).toLocaleString("en-US")} vs ${Math.trunc(totalPriorChecks).toLocaleString("en-US")} last year (${Math.trunc(totalDelta).toLocaleString("en-US")}, ${formatPct(totalDeltaPct)}).`
          : "No Plum daily check rows matched the selected stores and period.",
      insights: [
        "Source: public.plum_daily_store_sales.trans_count for both current and prior-year comparison windows.",
        "The query compares only the current period window against the matching prior-year period window.",
        "Net sales columns are included only as supporting context for average ticket.",
      ],
      followUps: [
        "Show the same checks comparison WTD",
        "Compare checks and net sales together",
        "Show checks by day instead of by store",
      ],
    };
  }

  if (input.kind === "store_lookup") {
    const row = input.rows[0] ?? null;
    const storeKey = String(
      row?.store_key ?? input.storeLookupKey ?? "",
    ).trim();
    const storeName = String(row?.store_name ?? "").trim();
    const isActive = row ? String(row.is_active) : "";
    if (storeName) {
      return {
        answer: `Store key ${storeKey} is "${storeName}".`,
        insights: [
          `Brand: ${String(row?.brand_key ?? BRAND_KEY)}`,
          `Active: ${isActive === "true" ? "Yes" : isActive === "false" ? "No" : "Unknown"}`,
        ],
        followUps: [
          `Show net sales trend for store ${storeKey}`,
          `Show labor % by hour for store ${storeKey}`,
          `Show invoice spend vs net sales for store ${storeKey}`,
        ],
      };
    }

    return {
      answer: `I couldn't find an accessible Rusty store with key ${String(input.storeLookupKey ?? "that key")}.`,
      insights: [
        "This can happen if that store key is outside your current scoped stores.",
      ],
      followUps: [
        "List all accessible store keys",
        "Try searching by display name",
      ],
    };
  }

  if (input.kind === "comp_store_count") {
    const row = input.rows[0] ?? null;
    const count = toNum(row?.comp_store_count);
    return {
      answer:
        count === null
          ? "I couldn't determine the comp-store count from the returned rows."
          : `There are ${Math.trunc(count).toLocaleString("en-US")} comp stores in your current scoped selection.`,
      insights: [
        "Comp stores are filtered using stores.comp = true.",
        "This count is also limited to your current scoped store keys and active stores.",
      ],
      followUps: [
        "List the comp stores with store key and name",
        "Show non-comp stores in the same scope",
        "Compare comp vs non-comp sales this period",
      ],
    };
  }

  if (input.kind === "invoice_item_weekly_trend") {
    const totalSpend = input.rows.reduce((sum, row) => {
      return sum + (toNum(row?.spend) ?? 0);
    }, 0);
    const totalLines = input.rows.reduce((sum, row) => {
      return sum + (toNum(row?.line_count) ?? 0);
    }, 0);
    const itemLabel = String(input.invoiceTrendItemName ?? "that item").trim();
    const storeLabel =
      input.invoiceTrendStoreKey && Number.isFinite(input.invoiceTrendStoreKey)
        ? ` for store key ${input.invoiceTrendStoreKey}`
        : "";
    const likelyLabels = (input.invoiceTrendLikelyMatches ?? [])
      .map((r) => String(r?.item_name ?? "").trim())
      .filter(Boolean)
      .slice(0, 3);

    if (input.rows.length < 1 && input.invoiceTrendMatchMode !== "likely") {
      return {
        answer: `No weekly invoice-item rows found for "${itemLabel}"${storeLabel} in the selected period.`,
        insights: [
          "This query is strict: normalized item_name match in invoice items.",
          "Totals are computed only from public.plum_daily_store_invoice_items.",
        ],
        followUps: [
          "Show likely item-name matches for this store",
          "Try a different date range",
          "Run the same trend across all scoped stores",
        ],
      };
    }

    if (input.invoiceTrendMatchMode === "likely") {
      return {
        answer: `No exact normalized match for "${itemLabel}"${storeLabel}; showing weekly trends for the closest invoice-item matches.`,
        insights: [
          likelyLabels.length > 0
            ? `Top likely matches: ${likelyLabels.join(", ")}`
            : "Top likely matches were selected from invoice item names in scope.",
          `Combined spend across shown weekly match rows: ${formatMoney(totalSpend)}`,
        ],
        followUps: [
          "Use one of these exact item names and rerun",
          "Compare these weekly trends to prior-year weeks",
          "Show likely matches across all scoped stores",
        ],
      };
    }

    return {
      answer: `Weekly invoice spend for "${itemLabel}"${storeLabel}: ${formatMoney(totalSpend)} across ${totalLines.toLocaleString("en-US")} lines.`,
      insights: [
        `Weeks returned: ${input.rows.length}`,
        `Average spend per line: ${formatMoney(totalLines > 0 ? totalSpend / totalLines : null)}`,
      ],
      followUps: [
        "Compare this weekly trend to prior-year weeks",
        "Show top stores for this same item",
        "Show top invoice items by weekly spend variance",
      ],
    };
  }

  return {
    answer:
      input.rows.length > 0
        ? "I ran the query and returned the strongest rows in the table."
        : "No rows matched the selected filters.",
    insights: [
      `Returned ${input.rows.length} rows for: ${input.question}`,
      "Use follow-up prompts to break this down by store or period.",
    ],
    followUps: [
      "Break this down by store",
      "Compare this against the prior period",
      "Show only top contributors",
    ],
  };
}

function comparisonWindowText(window: CopilotComparisonWindow | null): string {
  if (!window) return "";
  return `current=${window.current.start}..${window.current.end}, prior=${window.prior.start}..${window.prior.end}`;
}

function filtersSummaryText(input: {
  scopedStoreKeys: number[];
  window: CopilotComparisonWindow | null;
  mode: CopilotFilterMode;
  fiscalPeriod?: CopilotFiscalPeriod;
  asOf?: string;
}): string {
  const scopedKeys = input.scopedStoreKeys.join(",");
  if (input.mode === "fiscal") {
    return `brand_key='${BRAND_KEY}', scoped_store_keys in [${scopedKeys}] (for stores: numeric(store_key); for fact tables: join stores and scope by store_key), mode=fiscal, period=${input.fiscalPeriod ?? "PTD"}, asOf=${input.asOf ?? ""}, ${comparisonWindowText(input.window)}`;
  }
  return `brand_key='${BRAND_KEY}', scoped_store_keys in [${scopedKeys}] (for stores: numeric(store_key); for fact tables: join stores and scope by store_key), mode=custom, ${comparisonWindowText(input.window)}`;
}

async function ensureViewableSession(input: {
  sessionId: number;
  userId: number;
  brandKey: string;
}): Promise<{ id: number; isOwner: boolean } | null> {
  const session = await getAiCopilotSessionById(input.sessionId);
  if (!session) return null;
  if (session.brand_key !== input.brandKey) return null;
  if (session.user_id !== input.userId && !session.is_shared) return null;
  return { id: session.id, isOwner: session.user_id === input.userId };
}

type AgentQueryStep = {
  step: number;
  sql: string;
  chart: AiCopilotChartSpec | null;
  exec: Awaited<ReturnType<typeof runReadonlyQuery>>;
};

function buildAgentPlannerQuestion(input: {
  question: string;
  step: number;
  maxSteps: number;
  previousSteps: AgentQueryStep[];
}): string {
  if (input.previousSteps.length < 1) {
    return `${input.question}\n\nYou are on step ${input.step} of ${input.maxSteps}.`;
  }

  const prev = input.previousSteps
    .slice(-2)
    .map((s) => {
      const topRows = s.exec.rows.slice(0, 3);
      return `Step ${s.step}:\nSQL:\n${s.sql}\nRowCount:${s.exec.rowCount}\nTopRows:${JSON.stringify(topRows)}`;
    })
    .join("\n\n");

  return [
    input.question,
    "",
    `You are on step ${input.step} of ${input.maxSteps}.`,
    "Never filter stores by stores.id or alias.id. Scope by numeric(store_key).",
    "When querying fact tables, join public.stores first to map scoped store_key -> fact store_id.",
    "For net sales, revenue, average check, and % of net sales, use public.plum_daily_store_sales.net_sales as the source of truth.",
    "For checks, transactions, and traffic, use public.plum_daily_store_sales.trans_count as the source of truth.",
    "Do not use serving.fact_store_day_item_cogs.sales_cents as total net sales; it is item-level matched sales only.",
    "Prior steps already executed:",
    prev,
    "Write the next SQL query only if it materially improves confidence or drills into the driver.",
    "Do not repeat the exact same query.",
  ].join("\n");
}

function isLowSignalQuestion(question: string): boolean {
  const q = String(question ?? "")
    .trim()
    .toLowerCase();
  if (!q) return true;
  if (q.length <= 4) return true;
  return /^(hi|hey|hello|yo|sup|test|ping)\W*$/i.test(q);
}

function isGreetingQuestion(question: string): boolean {
  const q = String(question ?? "")
    .trim()
    .toLowerCase();
  if (!q) return false;
  return /^(hi|hey|hello|yo|sup|hola|good morning|good afternoon|good evening)\W*$/i.test(
    q,
  );
}

function defaultAgentObjectiveQuestion(question: string): string {
  if (!isLowSignalQuestion(question)) return question;
  return "For the selected stores and current window, show net sales and transaction count by store with highest sales first.";
}

function formatExecutionErrorForPlanner(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return msg.length > 800 ? `${msg.slice(0, 800)}...` : msg;
}

function shouldContinueAgentLoop(input: {
  question: string;
  step: number;
  maxSteps: number;
  previousSteps: AgentQueryStep[];
}): boolean {
  if (input.step >= input.maxSteps) return false;
  const latest = input.previousSteps[input.previousSteps.length - 1];
  if (!latest) return false;
  if (latest.exec.rowCount < 1) return true;
  if (input.previousSteps.length >= 2) {
    const prevSql =
      input.previousSteps[input.previousSteps.length - 2]?.sql.trim();
    if (prevSql && prevSql === latest.sql.trim()) return false;
  }

  const q = input.question.toLowerCase();
  const wantsDriverDepth =
    q.includes("why") ||
    q.includes("driver") ||
    q.includes("root cause") ||
    q.includes("cause") ||
    q.includes("expensive") ||
    q.includes("waste");

  if (!wantsDriverDepth) return false;
  return latest.exec.rowCount < 8;
}

function scoreAgentStep(step: AgentQueryStep, question: string): number {
  const cols = step.exec.columns.map((c) => String(c ?? "").toLowerCase());
  const q = question.toLowerCase();
  let score = 0;

  if (step.exec.rowCount > 0) score += 100;
  if (step.exec.rowCount === 1) score += 5;

  const hasMetricColumn = cols.some((c) =>
    /(net_sales|sales|revenue|amount|spend|cost|pct|percent|hours|qty|count|delta|margin|cogs|total)/.test(
      c,
    ),
  );
  if (hasMetricColumn) score += 45;

  const hasStoreName = cols.some((c) => /(store_name|display_name)/.test(c));
  if (hasStoreName) score += 10;

  const asksTopStore =
    /(top|most|highest|largest|best|made the most)/.test(q) &&
    /(store|location)/.test(q);
  if (asksTopStore) {
    const hasSalesLike = cols.some((c) =>
      /(total_net_sales|net_sales|sales|revenue|total_sales)/.test(c),
    );
    if (hasSalesLike) score += 60;
    if (/\border by\b[\s\S]*\bdesc\b/i.test(step.sql)) score += 10;
  }

  const metadataOnly =
    cols.length > 0 &&
    cols.every((c) =>
      /(store_id|store_key|store_name|display_name|is_active|brand_key|min_business_date|max_business_date|row_count|stores_with_data)/.test(
        c,
      ),
    );
  if (metadataOnly) score -= 35;

  // Prefer later steps only as a tiebreaker.
  score += Math.min(step.step, 20);
  return score;
}

function chooseRepresentativeAgentStep(
  steps: AgentQueryStep[],
  question: string,
): AgentQueryStep {
  if (steps.length < 1) {
    throw new Error("no agent steps executed");
  }
  return steps.reduce((best, current) => {
    const bestScore = scoreAgentStep(best, question);
    const currentScore = scoreAgentStep(current, question);
    if (currentScore > bestScore) return current;
    if (currentScore === bestScore && current.step > best.step) {
      return current;
    }
    return best;
  });
}

function parseStoredTableJson(value: unknown): {
  columns: string[];
  rows: Array<Record<string, unknown>>;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { columns: [], rows: [] };
  }

  const raw = value as {
    columns?: unknown;
    rows?: unknown;
  };

  return {
    columns: Array.isArray(raw.columns)
      ? raw.columns.map((v) => String(v))
      : [],
    rows: Array.isArray(raw.rows)
      ? raw.rows.filter(
          (row): row is Record<string, unknown> =>
            !!row && typeof row === "object" && !Array.isArray(row),
        )
      : [],
  };
}

function buildAgentPreviewRows(
  steps: AgentQueryStep[],
  representative: AgentQueryStep,
): Array<Record<string, unknown>> {
  if (representative.exec.rows.length > 0) {
    return representative.exec.rows
      .slice(0, 12)
      .map((row) => ({ _step: representative.step, ...row }));
  }

  const rows: Array<Record<string, unknown>> = [];
  for (const step of steps) {
    for (const row of step.exec.rows.slice(0, 4)) {
      rows.push({ _step: step.step, ...row });
    }
  }
  return rows.slice(0, 12);
}

function combineAgentSql(steps: AgentQueryStep[]): string {
  return steps.map((s) => `-- Step ${s.step}\n${s.sql}`).join("\n\n");
}

function topStoreSalesValue(
  row: Record<string, unknown>,
  preferredKeys: string[] = [],
): number | null {
  const dollarKeys = [
    "total_net_sales",
    "net_sales",
    "sales",
    "total_sales",
    "revenue",
    "total_revenue",
    "net_sales_dollars",
    "sales_dollars",
    "total_sales_dollars",
    "net_sales_amount",
    "total_net_sales_amount",
  ];
  const centsKeys = [
    "total_net_sales_cents",
    "net_sales_cents",
    "sales_cents",
    "total_sales_cents",
    "revenue_cents",
    "total_revenue_cents",
  ];

  const candidateKeys = [
    ...new Set(
      [...preferredKeys, ...dollarKeys, ...centsKeys]
        .map((key) => String(key ?? "").trim())
        .filter(Boolean),
    ),
  ];
  let zeroValue: number | null = null;
  for (const key of candidateKeys) {
    const value = toNum(row[key]);
    if (value === null) continue;
    const dollars = key.toLowerCase().includes("cents") ? value / 100 : value;
    if (dollars !== 0) return dollars;
    zeroValue = 0;
  }

  return zeroValue;
}

function maybeDeterministicTopStoreSummary(input: {
  question: string;
  rows: Array<Record<string, unknown>>;
  chart?: AiCopilotChartSpec | null;
}): AiCopilotSummary | null {
  const q = input.question.toLowerCase();
  const asksTopStore =
    /(top|most|highest|largest|best|made the most)/.test(q) &&
    /(store|location)/.test(q);
  const asksSales = /\b(sales|net sales|revenue|made|gross|topline)\b/.test(q);
  if (!asksTopStore) return null;
  if (!asksSales) return null;
  if (input.rows.length < 1) return null;

  const first = input.rows[0];
  const storeName = String(
    first?.store_name ?? first?.display_name ?? first?.store ?? "",
  ).trim();
  const sales = topStoreSalesValue(first, input.chart?.yKeys ?? []);

  if (!storeName || sales === null) return null;

  const storeId = String(first?.store_id ?? first?.store_key ?? "").trim();
  return {
    answer: `${storeName} made the most this period with ${formatMoney(sales)} in net sales.`,
    insights: [
      storeId
        ? `Top store key: ${storeId}`
        : "Top store identified from grouped sales.",
      "Ranking is based on the highest aggregated sales metric in the returned result.",
    ],
    followUps: [
      "Show top 10 stores by net sales",
      "Compare this store vs prior period",
      "Show this store's daily sales trend",
    ],
  };
}

export async function queryRustyAiCopilot(input: {
  userId: number;
  brandKey: string;
  question: string;
  filters: CopilotFilters;
  sessionId?: number;
  forceAgentic?: boolean;
}): Promise<CopilotQueryResult> {
  const question = String(input.question ?? "").trim();
  if (!question) throw new CopilotValidationError("question is required");
  if (
    !Array.isArray(input.filters.storeIds) ||
    input.filters.storeIds.length < 1
  ) {
    throw new CopilotValidationError(
      "filters.storeIds must include at least one store",
    );
  }
  const isGreeting = isGreetingQuestion(question);

  const kind = resolveQuestionKind(question);
  const isForceAgentic =
    input.forceAgentic === undefined
      ? FORCE_AGENTIC_MODE
      : Boolean(input.forceAgentic);
  const shouldUseStoreLookupTemplate = kind === "store_lookup";
  const shouldUseInvoiceTemplate =
    kind === "invoice_expensive" || kind === "invoice_item_weekly_trend";
  const shouldUseStoreLaborPayTemplate = kind === "store_labor_hourly_pay";
  const shouldUseNetSalesTemplate = kind === "net_sales_summary";
  const shouldUseChecksTemplate = kind === "checks_summary";
  const shouldUseTopStoreLaborTemplate =
    kind === "top_store_labor" || kind === "top_store_labor_pct";
  const shouldUseTopStoreTemplate = kind === "top_store_sales";
  const shouldUseCompStoreTemplate = kind === "comp_store_count";
  const useTemplatePaths =
    shouldUseInvoiceTemplate ||
    shouldUseStoreLookupTemplate ||
    shouldUseStoreLaborPayTemplate ||
    shouldUseNetSalesTemplate ||
    shouldUseChecksTemplate ||
    shouldUseTopStoreLaborTemplate ||
    shouldUseTopStoreTemplate ||
    shouldUseCompStoreTemplate ||
    !isForceAgentic;
  const agentObjectiveQuestion = defaultAgentObjectiveQuestion(question);
  const storeLookupKey = shouldUseStoreLookupTemplate
    ? extractStoreLookupKey(question)
    : null;
  const invoiceTrendItemName =
    kind === "invoice_item_weekly_trend"
      ? extractInvoiceTrendItemName(question)
      : null;
  const invoiceTrendStoreKey =
    kind === "invoice_item_weekly_trend"
      ? extractStoreLookupKey(question)
      : null;
  const laborPayStoreSearchTerm = shouldUseStoreLaborPayTemplate
    ? extractLaborPayStoreSearchTerm(question)
    : null;
  const netSalesStoreSearchTerms = shouldUseNetSalesTemplate
    ? extractNetSalesStoreSearchTerms(question)
    : [];
  const checksStoreSearchTerms = shouldUseChecksTemplate
    ? extractChecksStoreSearchTerms(question)
    : [];
  if (shouldUseStoreLookupTemplate && !storeLookupKey) {
    throw new CopilotValidationError(
      "Couldn't parse store key from question. Try: store with key '536'.",
    );
  }
  if (kind === "invoice_item_weekly_trend" && !invoiceTrendItemName) {
    throw new CopilotValidationError(
      "Couldn't parse invoice item name. Try: trend of 'ITEM NAME' week by week.",
    );
  }

  let sessionId = input.sessionId ?? null;
  if (sessionId !== null) {
    const viewable = await ensureViewableSession({
      sessionId,
      userId: input.userId,
      brandKey: input.brandKey,
    });
    if (!viewable) {
      throw new CopilotValidationError("session not found or not accessible");
    }
  } else {
    const session = await createAiCopilotSession({
      brandKey: input.brandKey,
      userId: input.userId,
      title: question.slice(0, 120),
    });
    sessionId = session.id;
  }

  const scopedStoreKeys = [...input.filters.storeIds];
  const requiresWindow =
    !isGreeting && !shouldUseStoreLookupTemplate && !shouldUseCompStoreTemplate;
  const inferredFiscalPeriod =
    input.filters.mode === "inferred" && requiresWindow
      ? inferFiscalPeriodFromQuestion(question)
      : null;

  if (input.filters.mode === "inferred" && requiresWindow) {
    if (!inferredFiscalPeriod) {
      const clarificationSummary: AiCopilotSummary = {
        answer: "Which time horizon should I use for that: WTD, PTD, or YTD?",
        insights: [
          "I need a time horizon before I query sales, labor, invoices, or COGS.",
          "Try adding WTD, PTD, or YTD to the question.",
        ],
        followUps: [`${question} WTD`, `${question} PTD`, `${question} YTD`],
      };
      const table = {
        columns: [] as string[],
        rows: [] as Array<Record<string, unknown>>,
      };
      const chart: AiCopilotChartSpec | null = null;
      const sql = "";
      const savedTurn = await appendAiCopilotTurn({
        sessionId,
        userQuestion: question,
        assistantAnswer: clarificationSummary.answer,
        insights: clarificationSummary.insights,
        chart,
        table,
        sqlText: sql,
        followUps: clarificationSummary.followUps,
      });
      await logAiCopilotSqlExecution({
        sessionId,
        turnId: savedTurn.id,
        sqlText: "-- clarification requested: no SQL executed",
        rowCount: 0,
        durationMs: 0,
        model: "none:clarification",
        errorText: null,
      });
      return {
        sessionId,
        answer: clarificationSummary.answer,
        insights: clarificationSummary.insights,
        followUps: clarificationSummary.followUps,
        chart,
        table,
        sql,
        meta: {
          model: "none:clarification",
          durationMs: 0,
          rowCount: 0,
        },
      };
    }
  }

  const effectiveFilters: CopilotFilters = { ...input.filters };
  if (requiresWindow && input.filters.mode === "inferred") {
    effectiveFilters.mode = "fiscal";
    effectiveFilters.fiscalPeriod = inferredFiscalPeriod ?? "PTD";
    effectiveFilters.asOf =
      input.filters.asOf ??
      (await latestBusinessDateForStores(scopedStoreKeys));
  } else if (
    requiresWindow &&
    input.filters.mode === "fiscal" &&
    !input.filters.asOf
  ) {
    effectiveFilters.asOf = await latestBusinessDateForStores(scopedStoreKeys);
  }

  const window = requiresWindow
    ? await resolveComparisonWindow(effectiveFilters)
    : null;

  const filtersSummary = filtersSummaryText({
    scopedStoreKeys,
    window,
    mode: effectiveFilters.mode,
    fiscalPeriod: effectiveFilters.fiscalPeriod,
    asOf: effectiveFilters.asOf,
  });

  if (isGreeting) {
    const greetingSummary: AiCopilotSummary = {
      answer: "Hi, how can I help you with Rusty analytics today?",
      insights: [
        "Ask about sales, labor, invoices, COGS, or store performance.",
        "I can compare fiscal periods and drill into drivers by store or hour.",
      ],
      followUps: [
        "Why were invoices more expensive this period vs last period?",
        "What hours wasted the most labor this week?",
        "Show top stores by net sales for this period",
      ],
    };

    const table = {
      columns: [] as string[],
      rows: [] as Array<Record<string, unknown>>,
    };
    const sql = "";
    const chart: AiCopilotChartSpec | null = null;
    const savedTurn = await appendAiCopilotTurn({
      sessionId,
      userQuestion: question,
      assistantAnswer: greetingSummary.answer,
      insights: greetingSummary.insights,
      chart,
      table,
      sqlText: sql,
      followUps: greetingSummary.followUps,
    });
    await logAiCopilotSqlExecution({
      sessionId,
      turnId: savedTurn.id,
      sqlText: "-- greeting: no SQL executed",
      rowCount: 0,
      durationMs: 0,
      model: "none:greeting",
      errorText: null,
    });
    return {
      sessionId,
      answer: greetingSummary.answer,
      insights: greetingSummary.insights,
      followUps: greetingSummary.followUps,
      chart,
      table,
      sql,
      meta: {
        model: "none:greeting",
        durationMs: 0,
        rowCount: 0,
        comparisonWindow: window ?? undefined,
      },
    };
  }

  let sql = "";
  let chart: AiCopilotChartSpec | null = null;
  let usedModel = provider.sqlModel;
  let summaryRow: Record<string, unknown> | null = null;
  let execResultPrecomputed: Awaited<
    ReturnType<typeof runReadonlyQuery>
  > | null = null;
  let previewRowsPrecomputed: Array<Record<string, unknown>> | null = null;
  let effectiveDurationMs: number | null = null;
  let invoiceTrendMatchMode: "exact" | "likely" | "none" = "none";
  let invoiceTrendLikelyMatches: Array<Record<string, unknown>> = [];
  let invoiceTrendUsedLikelyWeeklyRows = false;
  const successfulSqlExecutions: Array<{
    sqlText: string;
    rowCount: number;
    durationMs: number;
    model: string;
  }> = [];

  if (useTemplatePaths && kind === "invoice_expensive") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildInvoiceDriverSql(scopedStoreKeys, window);
    chart = {
      type: "bar",
      xKey: "category",
      yKeys: ["spend_delta"],
      title: "Invoice Spend Delta by Category",
    };
    usedModel = "template:invoice_expensive";

    const summarySql = buildInvoiceSummarySql(scopedStoreKeys, window);
    try {
      const summaryExec = await runReadonlyQuery(summarySql);
      summaryRow = summaryExec.rows[0] ?? null;
    } catch (error) {
      console.error("[ai-copilot:invoice-summary]", error);
    }
  } else if (useTemplatePaths && kind === "invoice_item_weekly_trend") {
    if (!window) throw new CopilotValidationError("comparison window required");
    const primarySql = buildInvoiceItemWeeklyTrendSql({
      scopedStoreKeys,
      window,
      itemName: invoiceTrendItemName as string,
      storeKey: invoiceTrendStoreKey,
    });
    const primaryExec = await runReadonlyQuery(primarySql);
    successfulSqlExecutions.push({
      sqlText: primaryExec.executedSql,
      rowCount: primaryExec.rowCount,
      durationMs: primaryExec.durationMs,
      model: "template:invoice_item_weekly_trend",
    });
    effectiveDurationMs = primaryExec.durationMs;

    if (primaryExec.rowCount > 0) {
      invoiceTrendMatchMode = "exact";
      execResultPrecomputed = primaryExec;
      sql = primaryExec.executedSql;
    } else {
      const likelySql = buildInvoiceItemLikelyCandidatesSql({
        scopedStoreKeys,
        window,
        itemName: invoiceTrendItemName as string,
        storeKey: invoiceTrendStoreKey,
      });
      const likelyExec = await runReadonlyQuery(likelySql);
      successfulSqlExecutions.push({
        sqlText: likelyExec.executedSql,
        rowCount: likelyExec.rowCount,
        durationMs: likelyExec.durationMs,
        model: "template:invoice_item_weekly_trend",
      });
      effectiveDurationMs += likelyExec.durationMs;
      invoiceTrendLikelyMatches = likelyExec.rows.slice(0, 5);

      if (likelyExec.rowCount > 0) {
        const candidateNorms = likelyExec.rows
          .map((r) => String(r?.item_name_norm ?? "").trim())
          .filter(Boolean)
          .slice(0, 3);
        const weeklyLikelySql = buildInvoiceItemWeeklyTrendForCandidateNormsSql(
          {
            scopedStoreKeys,
            window,
            candidateNorms,
            storeKey: invoiceTrendStoreKey,
          },
        );
        const weeklyLikelyExec = await runReadonlyQuery(weeklyLikelySql);
        successfulSqlExecutions.push({
          sqlText: weeklyLikelyExec.executedSql,
          rowCount: weeklyLikelyExec.rowCount,
          durationMs: weeklyLikelyExec.durationMs,
          model: "template:invoice_item_weekly_trend",
        });
        effectiveDurationMs =
          (effectiveDurationMs ?? 0) + weeklyLikelyExec.durationMs;

        invoiceTrendMatchMode = "likely";
        invoiceTrendUsedLikelyWeeklyRows = weeklyLikelyExec.rowCount > 0;
        execResultPrecomputed =
          weeklyLikelyExec.rowCount > 0 ? weeklyLikelyExec : likelyExec;
        sql = [
          primaryExec.executedSql,
          "-- Likely item-name candidates",
          likelyExec.executedSql,
          "-- Weekly trends for likely matches",
          weeklyLikelyExec.executedSql,
        ].join("\n\n");
      } else {
        invoiceTrendMatchMode = "none";
        execResultPrecomputed = primaryExec;
        sql = primaryExec.executedSql;
      }
    }

    chart = {
      type:
        invoiceTrendMatchMode === "likely" && !invoiceTrendUsedLikelyWeeklyRows
          ? "bar"
          : "line",
      xKey:
        invoiceTrendMatchMode === "likely" && !invoiceTrendUsedLikelyWeeklyRows
          ? "item_name"
          : "week_start",
      yKeys:
        invoiceTrendMatchMode === "likely" && !invoiceTrendUsedLikelyWeeklyRows
          ? ["total_spend"]
          : ["spend"],
      title:
        invoiceTrendMatchMode === "likely"
          ? "Weekly Invoice Spend Trend (Likely Matches)"
          : "Weekly Invoice Spend Trend",
    };
    usedModel = "template:invoice_item_weekly_trend";
  } else if (useTemplatePaths && kind === "labor_waste") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildLaborWasteSql(scopedStoreKeys, window);
    chart = {
      type: "bar",
      xKey: "hour_of_day",
      yKeys: ["waste_hours"],
      title: "Labor Waste Hours by Hour",
    };
    usedModel = "template:labor_waste";
  } else if (useTemplatePaths && kind === "store_labor_hourly_pay") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildStoreLaborHourlyPaySql({
      scopedStoreKeys,
      window,
      storeSearchTerm: laborPayStoreSearchTerm,
    });
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["avg_pay_per_labor_hour"],
      title: "Average Pay per Labor Hour",
    };
    usedModel = "template:store_labor_hourly_pay";
  } else if (useTemplatePaths && kind === "net_sales_summary") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildNetSalesSummarySql(
      scopedStoreKeys,
      window,
      netSalesStoreSearchTerms,
    );
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["net_sales", "prior_net_sales"],
      title: "Net Sales by Store",
    };
    usedModel = "template:net_sales_summary";
  } else if (useTemplatePaths && kind === "checks_summary") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildChecksSummarySql(
      scopedStoreKeys,
      window,
      checksStoreSearchTerms,
    );
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["checks", "prior_checks"],
      title: "Total Checks by Store",
    };
    usedModel = "template:checks_summary";
  } else if (shouldUseStoreLookupTemplate) {
    sql = buildStoreLookupSql(scopedStoreKeys, storeLookupKey as number);
    chart = null;
    usedModel = "template:store_lookup";
  } else if (useTemplatePaths && kind === "comp_store_count") {
    sql = buildCompStoreCountSql(scopedStoreKeys);
    chart = null;
    usedModel = "template:comp_store_count";
  } else if (useTemplatePaths && kind === "top_store_labor") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildTopStoreLaborSql(scopedStoreKeys, window);
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["total_labor_cost"],
      title: "Top Stores by Labor Cost",
    };
    usedModel = "template:top_store_labor";
  } else if (useTemplatePaths && kind === "top_store_labor_pct") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildTopStoreLaborPctSql(scopedStoreKeys, window);
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["labor_pct_net_sales"],
      title: "Top Stores by Labor % of Net Sales",
    };
    usedModel = "template:top_store_labor_pct";
  } else if (useTemplatePaths && kind === "top_store_sales") {
    if (!window) throw new CopilotValidationError("comparison window required");
    sql = buildTopStoreSalesSql(scopedStoreKeys, window);
    chart = {
      type: "bar",
      xKey: "store_name",
      yKeys: ["total_net_sales"],
      title: "Top Stores by Net Sales",
    };
    usedModel = "template:top_store_sales";
  } else {
    const agentSteps: AgentQueryStep[] = [];
    for (let step = 1; step <= AGENT_MAX_SQL_STEPS; step += 1) {
      let plannedSql = "";
      let plannedChart: AiCopilotChartSpec | null = null;
      let executed: Awaited<ReturnType<typeof runReadonlyQuery>> | null = null;
      let lastExecutionError: unknown = null;

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const correctiveContext = lastExecutionError
            ? `Previous SQL attempt failed: ${formatExecutionErrorForPlanner(lastExecutionError)}`
            : "";
          const plan = await provider.generatePlan({
            question: [
              buildAgentPlannerQuestion({
                question: agentObjectiveQuestion,
                step,
                maxSteps: AGENT_MAX_SQL_STEPS,
                previousSteps: agentSteps,
              }),
              correctiveContext,
              "Use only fully-qualified allowlisted table names (public.* or serving.*).",
            ]
              .filter(Boolean)
              .join("\n\n"),
            filtersSummary,
            allowedTables: [...ALLOWLISTED_TABLES],
            schemaGuide: AGENT_SCHEMA_GUIDE,
          });
          plannedSql = plan.sql;
          plannedChart = plan.chart;
        } catch (error) {
          console.error("[ai-copilot:generate-plan]", error);
          if (isForceAgentic) {
            throw new CopilotValidationError(
              "Agentic mode requires a working OpenAI configuration (OPENAI_API_KEY and model access).",
            );
          }
          if (!window)
            throw new CopilotValidationError("comparison window required");
          plannedSql = buildGenericFallbackSql(scopedStoreKeys, window);
          plannedChart = {
            type: "line",
            xKey: "business_date",
            yKeys: ["net_sales"],
            title: "Net Sales Trend",
          };
        }

        try {
          executed = await runReadonlyQuery(plannedSql);
          break;
        } catch (error) {
          lastExecutionError = error;
          await logAiCopilotSqlExecution({
            sessionId,
            turnId: null,
            sqlText: plannedSql,
            rowCount: 0,
            durationMs: 0,
            model: provider.sqlModel,
            errorText:
              error instanceof Error ? error.message : "sql execution failed",
          });
          const shouldRetry = attempt < 3 && isForceAgentic;
          if (shouldRetry) {
            continue;
          }
          if (isForceAgentic) {
            throw new CopilotValidationError(
              `Agentic SQL execution failed at step ${step}: ${
                error instanceof Error ? error.message : "query failed"
              }`,
            );
          }
          throw error;
        }
      }

      if (!executed) {
        throw new CopilotValidationError(
          `Agentic SQL execution failed at step ${step}: unable to produce a valid query.`,
        );
      }

      agentSteps.push({
        step,
        sql: executed.executedSql,
        chart: plannedChart,
        exec: executed,
      });

      if (
        !shouldContinueAgentLoop({
          question,
          step,
          maxSteps: AGENT_MAX_SQL_STEPS,
          previousSteps: agentSteps,
        })
      ) {
        break;
      }
    }

    const representativeStep = chooseRepresentativeAgentStep(
      agentSteps,
      question,
    );
    sql = combineAgentSql(agentSteps);
    chart = representativeStep.chart;
    usedModel = provider.sqlModel;
    execResultPrecomputed = representativeStep.exec;
    previewRowsPrecomputed = buildAgentPreviewRows(
      agentSteps,
      representativeStep,
    );
    effectiveDurationMs = agentSteps.reduce(
      (sum, s) => sum + s.exec.durationMs,
      0,
    );
    for (const s of agentSteps) {
      successfulSqlExecutions.push({
        sqlText: s.sql,
        rowCount: s.exec.rowCount,
        durationMs: s.exec.durationMs,
        model: provider.sqlModel,
      });
    }
  }

  let execResult: Awaited<ReturnType<typeof runReadonlyQuery>>;
  if (execResultPrecomputed) {
    execResult = execResultPrecomputed;
  } else {
    try {
      execResult = await runReadonlyQuery(sql);
      sql = execResult.executedSql;
      successfulSqlExecutions.push({
        sqlText: sql,
        rowCount: execResult.rowCount,
        durationMs: execResult.durationMs,
        model: usedModel,
      });
      effectiveDurationMs = execResult.durationMs;
    } catch (error) {
      await logAiCopilotSqlExecution({
        sessionId,
        turnId: null,
        sqlText: sql,
        rowCount: 0,
        durationMs: 0,
        model: usedModel,
        errorText:
          error instanceof Error ? error.message : "sql execution failed",
      });
      throw error;
    }
  }

  const previewRows = previewRowsPrecomputed ?? execResult.rows.slice(0, 12);
  let summary: AiCopilotSummary;
  if (
    kind === "store_lookup" ||
    kind === "store_labor_hourly_pay" ||
    kind === "net_sales_summary" ||
    kind === "checks_summary"
  ) {
    summary = fallbackSummary({
      question,
      rows: execResult.rows,
      kind,
      storeLookupKey,
      laborPayStoreSearchTerm,
      netSalesStoreSearchTerms,
      checksStoreSearchTerms,
    });
  } else if (
    kind === "invoice_expensive" ||
    kind === "invoice_item_weekly_trend"
  ) {
    summary = fallbackSummary({
      question,
      rows: execResult.rows,
      kind,
      invoiceSummaryRow: summaryRow,
      invoiceTrendItemName,
      invoiceTrendStoreKey,
      invoiceTrendMatchMode,
      invoiceTrendLikelyMatches,
    });
  } else {
    const deterministic = maybeDeterministicTopStoreSummary({
      question,
      rows: execResult.rows,
      chart,
    });
    if (deterministic) {
      summary = deterministic;
    } else {
      try {
        summary = await provider.summarizeResult({
          question,
          filtersSummary,
          rowCount: execResult.rowCount,
          rowsPreview: previewRows,
          comparisonWindowText: comparisonWindowText(window),
        });
      } catch (error) {
        console.error("[ai-copilot:summarize]", error);
        summary = fallbackSummary({
          question,
          rows: execResult.rows,
          kind,
          invoiceSummaryRow: summaryRow,
        });
        summary.insights = [
          ...summary.insights,
          "Summary used fallback formatter because model summarization failed.",
        ];
      }
    }
  }

  if (input.filters.mode === "inferred" && inferredFiscalPeriod) {
    summary.insights = [
      `Period inferred from your prompt: ${inferredFiscalPeriod}.`,
      ...summary.insights,
    ];
  }

  const table = {
    columns: execResult.columns,
    rows: execResult.rows,
  };

  const savedTurn = await appendAiCopilotTurn({
    sessionId,
    userQuestion: question,
    assistantAnswer: summary.answer,
    insights: summary.insights,
    chart,
    table,
    sqlText: sql,
    followUps: summary.followUps,
  });

  for (const execLog of successfulSqlExecutions) {
    await logAiCopilotSqlExecution({
      sessionId,
      turnId: savedTurn.id,
      sqlText: execLog.sqlText,
      rowCount: execLog.rowCount,
      durationMs: execLog.durationMs,
      model: execLog.model,
      errorText: null,
    });
  }

  return {
    sessionId,
    answer: summary.answer,
    insights: summary.insights,
    followUps: summary.followUps,
    chart,
    table,
    sql,
    meta: {
      model: usedModel,
      durationMs: effectiveDurationMs ?? execResult.durationMs,
      rowCount: execResult.rowCount,
      comparisonWindow: window ?? undefined,
    },
  };
}

export async function listRustyAiCopilotSessions(input: {
  userId: number;
  brandKey: string;
  limit: number;
}): Promise<CopilotSessionSummary[]> {
  const rows = await listAiCopilotSessionsForUser(input);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    isShared: row.is_shared,
    isOwner: row.is_owner,
    lastQuestion: row.last_question,
    lastTurnAt: row.last_turn_at,
    turnCount: row.turn_count,
    updatedAt: row.updated_at,
  }));
}

export async function getRustyAiCopilotSession(input: {
  userId: number;
  brandKey: string;
  sessionId: number;
}): Promise<CopilotSessionDetail | null> {
  const access = await ensureViewableSession({
    sessionId: input.sessionId,
    userId: input.userId,
    brandKey: input.brandKey,
  });
  if (!access) return null;

  const session = await getAiCopilotSessionById(input.sessionId);
  if (!session) return null;
  const turns = await listAiCopilotTurnsForSession(input.sessionId);

  return {
    id: session.id,
    title: session.title,
    isShared: session.is_shared,
    isOwner: access.isOwner,
    createdAt: session.created_at,
    updatedAt: session.updated_at,
    turns: turns.map((turn) => ({
      id: turn.id,
      turnNo: turn.turn_no,
      question: turn.user_question,
      answer: turn.assistant_answer,
      insights: Array.isArray(turn.insights_json)
        ? turn.insights_json.map((v) => String(v))
        : [],
      followUps: Array.isArray(turn.follow_ups_json)
        ? turn.follow_ups_json.map((v) => String(v))
        : [],
      chart:
        turn.chart_json && typeof turn.chart_json === "object"
          ? (turn.chart_json as AiCopilotChartSpec)
          : null,
      table: parseStoredTableJson(turn.table_json),
      sql: turn.sql_text,
      createdAt: turn.created_at,
    })),
  };
}

export async function updateRustyAiCopilotSession(input: {
  userId: number;
  brandKey: string;
  sessionId: number;
  title?: string;
  isShared?: boolean;
}): Promise<CopilotSessionSummary | null> {
  const existing = await getAiCopilotSessionById(input.sessionId);
  if (!existing || existing.brand_key !== input.brandKey) return null;
  if (existing.user_id !== input.userId) return null;

  const title = input.title?.trim();
  if (title !== undefined && title.length < 1) {
    throw new CopilotValidationError("title cannot be empty");
  }

  const updated = await updateAiCopilotSessionMetadata({
    sessionId: input.sessionId,
    userId: input.userId,
    title,
    isShared: input.isShared,
  });
  if (!updated) return null;

  const sessions = await listAiCopilotSessionsForUser({
    brandKey: input.brandKey,
    userId: input.userId,
    limit: 1,
  });
  const head = sessions.find((s) => s.id === updated.id);
  if (!head) {
    return {
      id: updated.id,
      title: updated.title,
      isShared: updated.is_shared,
      isOwner: true,
      lastQuestion: null,
      lastTurnAt: null,
      turnCount: 0,
      updatedAt: updated.updated_at,
    };
  }
  return {
    id: head.id,
    title: head.title,
    isShared: head.is_shared,
    isOwner: head.is_owner,
    lastQuestion: head.last_question,
    lastTurnAt: head.last_turn_at,
    turnCount: head.turn_count,
    updatedAt: head.updated_at,
  };
}

export { CopilotValidationError };
