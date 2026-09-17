import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { upsertMetricIngestionObservation } from "../repositories/metricQuality.repo";
import {
  runRustyPlumDailyFlashReport,
  type PlumSessionPayload,
} from "../services/plum/rustyPlumProxy.service";
import { sendRustyFailureAlert } from "../services/rusty/rustyOpsAlert.service";

const BRAND_KEY_DEFAULT = "rusty_taco";
const DEFAULT_START_DATE = "2025-01-01";
const DEFAULT_TIMEZONE = "America/Phoenix";
const DB_DATE_FLOOR = "2025-01-01";
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const INVOICE_ENDPOINT_PATH =
  "/hwot007/rest/auth/ajax/EOSiteFoodGroup.invoiceHistoryData";
const INVOICE_ACTION_ID = "EOSiteFoodGroup_invoiceHistoryData";

const SELECTED_HASH_DEFAULTS = {
  isSSOMultipleOrgExists: true,
  showPswdExpiryMsg: false,
  daysToPswdExpire: 341,
  isMobLogin: false,
  wIndex: 5,
  scaPK: 13879,
  saPK: 13,
  sauPK: 52303,
  scuPK: 54953,
  scPK: 12002,
  sccPK: 12002,
  frnchUserPk: 15159,
  frnchGrpPk: 25402,
  mid: "Menu_Inventory_Invoice",
  pmid: "Menu_Inventory_Invoice",
};

type IngestionTriggerType = "manual" | "scheduled" | "backfill";

type CliOptions = {
  brandKey: string;
  startDate: string;
  endDate: string;
  triggerType: IngestionTriggerType;
  timeoutMs: number;
  sleepMs: number;
  dryRun: boolean;
  debug: boolean;
  host: string | null;
  cookiesFile: string;
  headersFile: string;
  storeMappingFile: string;
  limitStores: number | null;
  refreshOn401: boolean;
  sessionHelperPath: string;
  sessionPython: string;
  sessionOrg: string;
  sessionHeadful: boolean;
  bootstrapFromHost: boolean;
  hostSnapshotBusiDate: string;
};

type JsonObj = Record<string, unknown>;

type MappingStore = {
  ssPK: number;
  storeKey: string;
  org: string;
};

type StoreJob = {
  ssPK: number;
  storeKey: string;
  org: string;
  dbStoreId: number;
};

type AuthArtifacts = {
  cookies: JsonObj;
  headers: JsonObj;
  selectedMeta: JsonObj;
  csrf: string;
  headerHost: string | null;
  inferredHost: string | null;
};

type InvoiceHttpResult = {
  hostUsed: string;
  urlUsed: string;
  statusCode: number;
  bodyText: string;
  payload: JsonObj | null;
};

type InvoiceHeaderRow = {
  brand_key: string;
  store_id: number;
  business_date: string;
  receive_date: string | null;
  invoice_pk: number;
  invoice_num: string;
  supplier_id: string | null;
  supplier_name: string | null;
  po_number: string | null;
  status: string | null;
  connector_pk: number | null;
  poll_seq_no: number;
  no_of_items: number;
  no_of_credit_memo: number;
  rec_inv_amt: string;
  dvl_total_amount: string;
  ttl_credit_amount: string;
  is_e_vendor: boolean;
  is_delivery_in_future: boolean;
  is_show_dvl_date: boolean;
  is_manual: boolean;
  can_delete_manual: boolean;
  show_mismatch: boolean;
  is_attachment_attached: boolean;
  constructed_at_text: string | null;
  last_updated_at_text: string | null;
  scraped_at: string;
  no_data: boolean;
  source: "plum_pos";
  raw_payload: JsonObj | null;
};

type InvoiceItemRow = {
  brand_key: string;
  store_id: number;
  business_date: string;
  receive_date: string | null;
  invoice_pk: number;
  invoice_line_pk: number;
  invoice_num: string | null;
  invoice_type: string | null;
  invoice_status: string | null;
  invoice_po_number: string | null;
  is_credit_invoice: boolean;
  is_posted: boolean;
  eo_site_vit_pk: number | null;
  unique_key: string | null;
  sku_number: string | null;
  item_name: string | null;
  cust_ing_catgry_name: string | null;
  case_unit_str: string | null;
  case_description: string | null;
  rpt_unit_desc: string | null;
  ordered_unit: string | null;
  item_unit_detail: string | null;
  vit_unit_detail: string | null;
  obj_url: string | null;
  ordered_qnt: string;
  shipped_qnt: string;
  received_qnt: string;
  shipped_base_unit_qty: string;
  received_base_unit_qty: string;
  shipped_rpt_unit_qty: string;
  received_rpt_unit_qty: string;
  num_base_units_per_case: string;
  num_rpt_units_per_case: string;
  conv_value: string;
  unit_price: string;
  base_price: string;
  ui_item_price: string;
  dvl_cost: string;
  total_price: string;
  unit_taxes: string;
  base_unit_tax: string;
  is_ack_exp_for_invoice: boolean;
  is_catch_item: boolean;
  is_lto_item: boolean;
  is_new_case_unit: boolean;
  is_tax_based: boolean;
  scraped_at: string;
  no_data: boolean;
  source: "plum_pos";
  raw_payload: JsonObj | null;
};

type SupplierRow = {
  brand_key: string;
  store_id: number;
  supplier_pk: number;
  vendor_pk: number | null;
  supplier_name: string | null;
  supplier_identifier: string | null;
  vendor_type: number | null;
  is_active: boolean;
  is_item_level_tax: boolean;
  is_auto_credit_gen: boolean;
  is_allow_edit_tax: boolean;
  is_allow_edit_price: boolean;
  active_vit_count: number;
  active_item_count: number | null;
  item_count: number | null;
  scraped_at: string;
  source: "plum_pos";
  raw_payload: JsonObj | null;
};

type ParsedStorePayload = {
  invoiceRows: InvoiceHeaderRow[];
  itemRows: InvoiceItemRow[];
  supplierRows: SupplierRow[];
  parseWarnings: string[];
};

type FailedStore = {
  ssPK: number;
  storeKey: string;
  reason: string;
  statusCode?: number;
  hostUsed?: string;
  detail?: string;
};

type UpsertedStore = {
  ssPK: number;
  storeKey: string;
  invoices: number;
  items: number;
  suppliers: number;
  hostUsed: string;
};

type RunProgress = {
  rowsAttempted: number;
  rowsUpserted: number;
  rowsFailed: number;
  failedRows: FailedStore[];
  upsertedRows: UpsertedStore[];
};

type InvoiceObservationContext = {
  runId: number;
  triggerType: IngestionTriggerType;
  brandKey: string;
  storeId: number;
  storeKey: string;
  ssPK: number;
  startDate: string;
  endDate: string;
  attemptedAt: Date;
};

function parseArgValue(args: string[], name: string): string | null {
  const idx = args.indexOf(name);
  if (idx === -1) return null;
  return args[idx + 1] ?? null;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function parseIntOrDefault(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseNullablePositiveInt(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseTriggerType(raw: string | null): IngestionTriggerType {
  const value = String(raw ?? "backfill")
    .trim()
    .toLowerCase();
  if (value === "manual" || value === "scheduled" || value === "backfill") {
    return value;
  }
  throw new Error("--trigger-type must be one of: manual, scheduled, backfill");
}

function assertYmd(value: string, field: string): void {
  if (!YMD_RE.test(value)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`${field} is not a valid date`);
  }
}

export function shiftInvoiceDate(value: string, deltaDays: number): string {
  assertYmd(value, "invoiceDate");
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.trunc(deltaDays));
  return date.toISOString().slice(0, 10);
}

function getTodayInTimezone(timezone: string): string {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(now);
}

function ymdToUsDate(ymd: string): string {
  const [yyyy, mm, dd] = ymd.split("-");
  return `${mm}/${dd}/${yyyy}`;
}

function usDateToYmd(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;

  if (YMD_RE.test(text)) {
    return text;
  }

  const mdY = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdY) {
    const mm = mdY[1].padStart(2, "0");
    const dd = mdY[2].padStart(2, "0");
    const yyyy = mdY[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

function isAtOrAfterDateFloor(ymd: string): boolean {
  return ymd >= DB_DATE_FLOOR;
}

function normalizeStoreKey(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const digits = text.replace(/\D/g, "");
  if (!digits) return text;
  const parsed = Number.parseInt(digits, 10);
  if (!Number.isFinite(parsed)) return text;
  return String(parsed);
}

function asRecord(value: unknown): JsonObj | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as JsonObj;
}

function asArray(value: unknown): unknown[] | null {
  if (!Array.isArray(value)) return null;
  return value;
}

function deepGet(value: unknown, ...keys: string[]): unknown {
  let cur: unknown = value;
  for (const key of keys) {
    const rec = asRecord(cur);
    if (!rec || !(key in rec)) return null;
    cur = rec[key];
  }
  return cur;
}

function toBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const t = value.trim().toLowerCase();
    return t === "true" || t === "1" || t === "yes";
  }
  return false;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toNumericString(value: unknown, fallback = "0"): string {
  const n = toFiniteNumber(value);
  return n === null ? fallback : String(n);
}

function toPositiveInt(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  if (!Number.isFinite(i) || i <= 0) return null;
  return i;
}

function toNullableInt(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  return Number.isFinite(i) ? i : null;
}

function toNonNegativeInt(value: unknown, fallback = 0): number {
  const n = toFiniteNumber(value);
  if (n === null) return fallback;
  const i = Math.trunc(n);
  if (!Number.isFinite(i) || i < 0) return fallback;
  return i;
}

function asString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function nullableText(value: unknown): string | null {
  const text = asString(value);
  return text ? text : null;
}

function decodeURIComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseSelectedApp(rawValue: unknown): JsonObj {
  if (typeof rawValue !== "string" || !rawValue.trim()) return {};
  if (rawValue.trim().toLowerCase() === "null") return {};

  const candidates = [rawValue.trim(), decodeURIComponentSafe(rawValue.trim())];
  let meta: JsonObj | null = null;

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const rec = asRecord(parsed);
      if (rec) {
        meta = rec;
        break;
      }
    } catch {
      // try next candidate
    }
  }

  if (!meta) return {};

  const appUrl = asString(meta.appUrl);
  const match = appUrl.match(/\/main\/([^/]+)\//);
  if (!match) return meta;

  const blob = match[1];
  const padLen = (4 - (blob.length % 4)) % 4;
  const padded = blob + "=".repeat(padLen);

  try {
    const decoded = Buffer.from(padded, "base64").toString("utf-8");
    const deep = asRecord(JSON.parse(decoded));
    if (deep) {
      return { ...meta, ...deep };
    }
  } catch {
    // ignore deep parse failures
  }

  return meta;
}

function inferHostFromCookies(cookies: JsonObj): string | null {
  const hostRegex = /https:\/\/(gcpu[0-9]+\.plumpos\.com)\//i;
  for (const value of Object.values(cookies)) {
    if (typeof value !== "string") continue;
    const decoded = decodeURIComponentSafe(value);
    const match = decoded.match(hostRegex);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return null;
}

function fallbackHost(host: string): string | null {
  const h = host.toLowerCase();
  if (h === "gcpu1.plumpos.com") return "gcpu2.plumpos.com";
  if (h === "gcpu2.plumpos.com") return "gcpu1.plumpos.com";
  return null;
}

function buildCookieHeader(cookies: JsonObj): string {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(cookies)) {
    if (value === null || value === undefined) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      pairs.push(`${key}=${String(value)}`);
    }
  }
  return pairs.join("; ");
}

function buildSelectedObjectHash(ssPK: number, meta: JsonObj): JsonObj {
  const boolFromMeta = (key: string, fallback: boolean): boolean => {
    if (!(key in meta)) return fallback;
    return toBoolean(meta[key]);
  };

  const intFromMeta = (key: string, fallback: number): number => {
    const parsed = toNullableInt(meta[key]);
    return parsed === null ? fallback : parsed;
  };

  const mid = asString(meta.mid) || SELECTED_HASH_DEFAULTS.mid;
  const pmid = asString(meta.pmid) || mid || SELECTED_HASH_DEFAULTS.pmid;

  return {
    isSSOMultipleOrgExists: boolFromMeta(
      "isSSOMultipleOrgExists",
      SELECTED_HASH_DEFAULTS.isSSOMultipleOrgExists,
    ),
    showPswdExpiryMsg: boolFromMeta(
      "showPswdExpiryMsg",
      SELECTED_HASH_DEFAULTS.showPswdExpiryMsg,
    ),
    daysToPswdExpire: intFromMeta(
      "daysToPswdExpire",
      SELECTED_HASH_DEFAULTS.daysToPswdExpire,
    ),
    isMobLogin: boolFromMeta("isMobLogin", SELECTED_HASH_DEFAULTS.isMobLogin),
    wIndex: intFromMeta("wIndex", SELECTED_HASH_DEFAULTS.wIndex),
    scaPK: intFromMeta("scaPK", SELECTED_HASH_DEFAULTS.scaPK),
    saPK: intFromMeta("saPK", SELECTED_HASH_DEFAULTS.saPK),
    sauPK: intFromMeta("sauPK", SELECTED_HASH_DEFAULTS.sauPK),
    scuPK: intFromMeta("scuPK", SELECTED_HASH_DEFAULTS.scuPK),
    scPK: intFromMeta("scPK", SELECTED_HASH_DEFAULTS.scPK),
    sccPK: intFromMeta("sccPK", SELECTED_HASH_DEFAULTS.sccPK),
    ssPK,
    frnchUserPk: intFromMeta("frnchUserPk", SELECTED_HASH_DEFAULTS.frnchUserPk),
    frnchGrpPk: intFromMeta("frnchGrpPk", SELECTED_HASH_DEFAULTS.frnchGrpPk),
    mid,
    tableState: {},
    dvlPk: null,
    cmPK: null,
    pmid,
  };
}

function buildInvoiceRequestBody(input: {
  ssPK: number;
  selectedMeta: JsonObj;
  startDateYmd: string;
  endDateYmd: string;
}): JsonObj {
  return {
    objectHash: {
      startDate: ymdToUsDate(input.startDateYmd),
      endDate: ymdToUsDate(input.endDateYmd),
      isDefault: false,
    },
    queryParamHash: {
      actionID: INVOICE_ACTION_ID,
      langId: "en",
    },
    selectedObjectHash: buildSelectedObjectHash(input.ssPK, input.selectedMeta),
  };
}

function buildRequestHeaders(input: {
  host: string;
  cookieHeader: string;
  csrf: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Content-Type": "application/json;charset=utf-8",
    Origin: `https://${input.host}`,
    Referer: `https://${input.host}/hwot007/`,
    Connection: "keep-alive",
    "X-Requested-With": "XMLHttpRequest",
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:150.0) Gecko/20100101 Firefox/150.0",
    Cookie: input.cookieHeader,
  };
  if (input.csrf) {
    headers.csrf = input.csrf;
    headers["X-CSRF-Token"] = input.csrf;
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function requestInvoicesForStore(input: {
  primaryHost: string;
  secondaryHost: string | null;
  cookieHeader: string;
  csrf: string;
  requestBody: JsonObj;
  timeoutMs: number;
}): Promise<InvoiceHttpResult> {
  const postToHost = async (host: string): Promise<InvoiceHttpResult> => {
    const url = `https://${host}${INVOICE_ENDPOINT_PATH}`;
    const headers = buildRequestHeaders({
      host,
      cookieHeader: input.cookieHeader,
      csrf: input.csrf,
    });

    const response = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(input.requestBody),
      },
      input.timeoutMs,
    );

    const bodyText = await response.text();
    let payload: JsonObj | null = null;
    try {
      const parsed = JSON.parse(bodyText);
      payload = asRecord(parsed);
    } catch {
      payload = null;
    }

    return {
      hostUsed: host,
      urlUsed: url,
      statusCode: response.status,
      bodyText,
      payload,
    };
  };

  let firstResult: InvoiceHttpResult;
  try {
    firstResult = await postToHost(input.primaryHost);
  } catch (err) {
    if (!input.secondaryHost) {
      throw err;
    }
    return postToHost(input.secondaryHost);
  }

  if (
    firstResult.statusCode === 401 &&
    input.secondaryHost &&
    input.secondaryHost !== input.primaryHost
  ) {
    return postToHost(input.secondaryHost);
  }

  return firstResult;
}

function dedupeByKey<T>(rows: T[], keyFn: (row: T) => string): T[] {
  const out = new Map<string, T>();
  for (const row of rows) {
    out.set(keyFn(row), row);
  }
  return Array.from(out.values());
}

function parseStoreInvoicePayload(input: {
  payload: JsonObj;
  brandKey: string;
  dbStoreId: number;
  expectedStoreKey: string;
  scrapedAtIso: string;
}): ParsedStorePayload {
  const parseWarnings: string[] = [];
  const invoiceRows: InvoiceHeaderRow[] = [];
  const itemRows: InvoiceItemRow[] = [];
  const supplierRows: SupplierRow[] = [];

  const data = asRecord(
    deepGet(input.payload, "responseResult", "result", "data"),
  );
  if (!data) {
    const statusCode = asString(
      deepGet(input.payload, "responseMsg", "statusInfo", "statusCode"),
    );
    const statusMesg = asString(
      deepGet(input.payload, "responseMsg", "statusInfo", "statusMesg"),
    );
    const detail = [statusCode, statusMesg].filter(Boolean).join(" ");
    parseWarnings.push(
      detail
        ? `missing responseResult.result.data (${detail})`
        : "missing responseResult.result.data in response payload",
    );
    return { invoiceRows, itemRows, supplierRows, parseWarnings };
  }

  const eoDvlInvoiceArray = asArray(data.eoDvlInvoiceArray);
  if (!eoDvlInvoiceArray) {
    parseWarnings.push("missing eoDvlInvoiceArray in response payload");
    return { invoiceRows, itemRows, supplierRows, parseWarnings };
  }

  const eoSupplierArray = asArray(data.eoSupplierArray) ?? [];

  for (const rawInvoice of eoDvlInvoiceArray) {
    const invoice = asRecord(rawInvoice);
    if (!invoice) {
      parseWarnings.push("skipped non-object invoice row");
      continue;
    }

    const invoicePk = toPositiveInt(invoice.primaryKey);
    const businessDate = usDateToYmd(invoice.busiDate);

    if (!invoicePk || !businessDate) {
      parseWarnings.push(
        "skipped invoice row with missing primaryKey or busiDate",
      );
      continue;
    }

    if (!isAtOrAfterDateFloor(businessDate)) {
      parseWarnings.push(
        `skipped invoice_pk=${invoicePk} business_date=${businessDate} (< ${DB_DATE_FLOOR})`,
      );
      continue;
    }

    const payloadStoreKey = normalizeStoreKey(invoice.storeID);
    if (payloadStoreKey && payloadStoreKey !== input.expectedStoreKey) {
      parseWarnings.push(
        `invoice_pk=${invoicePk} store_mismatch payload=${payloadStoreKey} expected=${input.expectedStoreKey}`,
      );
    }

    const receiveDateRaw = usDateToYmd(invoice.receiveDate);
    const receiveDate =
      receiveDateRaw && isAtOrAfterDateFloor(receiveDateRaw)
        ? receiveDateRaw
        : null;
    if (receiveDateRaw && !receiveDate) {
      parseWarnings.push(
        `invoice_pk=${invoicePk} receive_date=${receiveDateRaw} coerced_to_null (< ${DB_DATE_FLOOR})`,
      );
    }

    const invoiceNum = asString(invoice.invoiceNum) || String(invoicePk);

    invoiceRows.push({
      brand_key: input.brandKey,
      store_id: input.dbStoreId,
      business_date: businessDate,
      receive_date: receiveDate,
      invoice_pk: invoicePk,
      invoice_num: invoiceNum,
      supplier_id: nullableText(invoice.supplierID),
      supplier_name: nullableText(invoice.supplierName),
      po_number: nullableText(invoice.poNumber),
      status: nullableText(invoice.status),
      connector_pk: toPositiveInt(invoice.connectorPK),
      poll_seq_no: toNonNegativeInt(invoice.pollSeqNo, 0),
      no_of_items: toNonNegativeInt(invoice.noOfItems, 0),
      no_of_credit_memo: toNonNegativeInt(invoice.noOfCreditMemo, 0),
      rec_inv_amt: toNumericString(invoice.recInvAmt, "0"),
      dvl_total_amount: toNumericString(invoice.dvlTotalAmount, "0"),
      ttl_credit_amount: toNumericString(invoice.ttlCreditAmount, "0"),
      is_e_vendor: toBoolean(invoice.isEVendor),
      is_delivery_in_future: toBoolean(invoice.isDeliveryInFuture),
      is_show_dvl_date: toBoolean(invoice.isShowDvlDate),
      is_manual: toBoolean(invoice.isManual),
      can_delete_manual: toBoolean(invoice.canDeleteManual),
      show_mismatch: toBoolean(invoice.showMisMatch),
      is_attachment_attached: toBoolean(invoice.isAttachmentAttached),
      constructed_at_text: nullableText(invoice.constructedAt),
      last_updated_at_text: nullableText(invoice.lastUpdatedAt),
      scraped_at: input.scrapedAtIso,
      no_data: false,
      source: "plum_pos",
      raw_payload: invoice,
    });

    const lineList = asArray(invoice.dvlInvoiceArray) ?? [];
    for (const rawLine of lineList) {
      const line = asRecord(rawLine);
      if (!line) {
        parseWarnings.push(
          `skipped non-object invoice line for invoice_pk=${invoicePk}`,
        );
        continue;
      }

      const invoiceLinePk = toPositiveInt(line.primaryKey);
      if (!invoiceLinePk) {
        parseWarnings.push(
          `skipped invoice line with missing primaryKey for invoice_pk=${invoicePk}`,
        );
        continue;
      }

      const lineBusinessDate = usDateToYmd(line.busiDate) ?? businessDate;
      if (!isAtOrAfterDateFloor(lineBusinessDate)) {
        parseWarnings.push(
          `skipped invoice_line_pk=${invoiceLinePk} business_date=${lineBusinessDate} (< ${DB_DATE_FLOOR})`,
        );
        continue;
      }

      const lineReceiveDateRaw = usDateToYmd(line.receiveDate) ?? receiveDate;
      const lineReceiveDate =
        lineReceiveDateRaw && isAtOrAfterDateFloor(lineReceiveDateRaw)
          ? lineReceiveDateRaw
          : null;

      itemRows.push({
        brand_key: input.brandKey,
        store_id: input.dbStoreId,
        business_date: lineBusinessDate,
        receive_date: lineReceiveDate,
        invoice_pk: invoicePk,
        invoice_line_pk: invoiceLinePk,
        invoice_num:
          nullableText(line["eoDvlInvoice.invoiceNum"]) ?? invoiceNum,
        invoice_type: nullableText(line["eoDvlInvoice.invoiceType"]),
        invoice_status: nullableText(line["eoDvlInvoice.status"]),
        invoice_po_number: nullableText(line["eoDvlInvoice.poNumber"]),
        is_credit_invoice: toBoolean(line["eoDvlInvoice.isCreditInvoice"]),
        is_posted: toBoolean(line["eoDvlInvoice.isPosted"]),
        eo_site_vit_pk: toPositiveInt(line.eoSiteVit),
        unique_key: nullableText(line.uniqueKey),
        sku_number: nullableText(line.skuNumber),
        item_name: nullableText(line.itemName),
        cust_ing_catgry_name: nullableText(line.custIngCatgryName),
        case_unit_str: nullableText(line.caseUnitStr),
        case_description: nullableText(line.caseDescription),
        rpt_unit_desc: nullableText(line.rptUnitDesc),
        ordered_unit: nullableText(line.orderedUnit),
        item_unit_detail: nullableText(line.itemUnitDetail),
        vit_unit_detail: nullableText(line.vitUnitDetail),
        obj_url: nullableText(line.objUrl),
        ordered_qnt: toNumericString(line.orderedQnt, "0"),
        shipped_qnt: toNumericString(line.shippedQnt, "0"),
        received_qnt: toNumericString(line.receivedQnt, "0"),
        shipped_base_unit_qty: toNumericString(line.shippedBaseUnitQty, "0"),
        received_base_unit_qty: toNumericString(line.receivedBaseUnitQty, "0"),
        shipped_rpt_unit_qty: toNumericString(line.shippedRptUnitQty, "0"),
        received_rpt_unit_qty: toNumericString(line.receivedRptUnitQty, "0"),
        num_base_units_per_case: toNumericString(line.numBaseUnitsPerCase, "0"),
        num_rpt_units_per_case: toNumericString(line.numRptUnitsPerCase, "0"),
        conv_value: toNumericString(line.convValue, "0"),
        unit_price: toNumericString(line.unitPrice, "0"),
        base_price: toNumericString(line.basePrice, "0"),
        ui_item_price: toNumericString(line.uiItemPrice, "0"),
        dvl_cost: toNumericString(line.dvlCost, "0"),
        total_price: toNumericString(line.totalPrice, "0"),
        unit_taxes: toNumericString(line.unitTaxes, "0"),
        base_unit_tax: toNumericString(line.baseUnitTax, "0"),
        is_ack_exp_for_invoice: toBoolean(line.isAckExpforInvoice),
        is_catch_item: toBoolean(line.isCatchItem),
        is_lto_item: toBoolean(line.isLtoItem),
        is_new_case_unit: toBoolean(line.isNewCaseUnit),
        is_tax_based: toBoolean(line.isTaxBased),
        scraped_at: input.scrapedAtIso,
        no_data: false,
        source: "plum_pos",
        raw_payload: line,
      });
    }
  }

  for (const rawSupplier of eoSupplierArray) {
    const supplier = asRecord(rawSupplier);
    if (!supplier) continue;

    const supplierPk = toPositiveInt(supplier.primaryKey);
    if (!supplierPk) continue;

    const eoCustVendor = asRecord(supplier.eoCustVendor);

    supplierRows.push({
      brand_key: input.brandKey,
      store_id: input.dbStoreId,
      supplier_pk: supplierPk,
      vendor_pk: toPositiveInt(eoCustVendor?.primaryKey),
      supplier_name: nullableText(eoCustVendor?.name),
      supplier_identifier: nullableText(eoCustVendor?.idenNo),
      vendor_type: toNullableInt(eoCustVendor?.vendorType),
      is_active: toBoolean(supplier.isActive ?? eoCustVendor?.isActive),
      is_item_level_tax: toBoolean(eoCustVendor?.isItemLevelTax),
      is_auto_credit_gen: toBoolean(eoCustVendor?.isAutoCreditGen),
      is_allow_edit_tax: toBoolean(eoCustVendor?.isAllowEditTax),
      is_allow_edit_price: toBoolean(eoCustVendor?.isAllowEditPrice),
      active_vit_count: toNonNegativeInt(supplier.activeVitCount, 0),
      active_item_count: toNullableInt(eoCustVendor?.activeItemCount),
      item_count: toNullableInt(eoCustVendor?.itemCount),
      scraped_at: input.scrapedAtIso,
      source: "plum_pos",
      raw_payload: supplier,
    });
  }

  return {
    invoiceRows: dedupeByKey(invoiceRows, (row) => String(row.invoice_pk)),
    itemRows: dedupeByKey(itemRows, (row) => String(row.invoice_line_pk)),
    supplierRows: dedupeByKey(supplierRows, (row) => String(row.supplier_pk)),
    parseWarnings,
  };
}

export function isInvoicePayloadAuthoritative(warnings: string[]): boolean {
  return !warnings.some((warning) =>
    /missing responseResult|missing eoDvlInvoiceArray|skipped non-object invoice row|missing primaryKey or busiDate|store_mismatch|skipped non-object invoice line|skipped invoice line with missing primaryKey|skipped invoice_line_pk=/i.test(
      warning,
    ),
  );
}

function summarizeBody(bodyText: string): string {
  const oneLine = bodyText.replace(/\s+/g, " ").trim();
  if (!oneLine) return "<empty>";
  return oneLine.slice(0, 300);
}

async function ensureInvoiceTablesExist(): Promise<void> {
  const required = [
    "public.plum_daily_store_invoices",
    "public.plum_daily_store_invoice_items",
    "public.plum_store_invoice_suppliers",
    "public.plum_invoice_ingestion_runs",
  ];

  const { rows } = await pool.query<{ rel: string | null }>(
    `SELECT to_regclass(unnest($1::text[]))::text AS rel`,
    [required],
  );

  const missing = rows
    .map((r, idx) => ({ rel: r.rel, expected: required[idx] }))
    .filter((r) => !r.rel)
    .map((r) => r.expected);

  if (missing.length > 0) {
    throw new Error(
      `Missing required tables: ${missing.join(", ")}. Run docs/db/plum_invoice_history.sql first.`,
    );
  }
}

async function lookupStoreIdByNormalizedKey(
  brandKey: string,
): Promise<Map<string, number>> {
  const { rows } = await pool.query<{ id: number; store_key: string }>(
    `
      SELECT id, store_key
      FROM public.stores
      WHERE brand_key = $1
    `,
    [brandKey],
  );

  const out = new Map<string, number>();
  for (const row of rows) {
    const normalized = normalizeStoreKey(row.store_key);
    if (!normalized) continue;
    out.set(normalized, row.id);
  }
  return out;
}

function resolveDefaultDataPath(fileName: string): string {
  const candidates = [
    path.resolve(process.cwd(), "../plum_scraping/data", fileName),
    path.resolve(process.cwd(), "plum_scraping/data", fileName),
    path.resolve(process.cwd(), "../../plum_scraping/data", fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function resolveDefaultScriptPath(fileName: string): string {
  const candidates = [
    path.resolve(process.cwd(), "../plum_scraping/scripts", fileName),
    path.resolve(process.cwd(), "plum_scraping/scripts", fileName),
    path.resolve(process.cwd(), "../../plum_scraping/scripts", fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function resolveDefaultSessionPython(): string {
  const candidates = [
    path.resolve(process.cwd(), "../.venv-plum/bin/python"),
    path.resolve(process.cwd(), ".venv-plum/bin/python"),
    path.resolve(process.cwd(), "../../.venv-plum/bin/python"),
    path.resolve(process.cwd(), "../.venv/bin/python"),
    path.resolve(process.cwd(), ".venv/bin/python"),
    path.resolve(process.cwd(), "../../.venv/bin/python"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "python3";
}

function runSessionHelper(input: {
  sessionPython: string;
  sessionHelperPath: string;
  host: string;
  org: string;
  headful: boolean;
  cookiesFile: string;
  headersFile: string;
}): { ok: boolean; detail: string } {
  const args = [
    input.sessionHelperPath,
    "--org",
    input.org,
    "--host",
    input.host,
    "--cookies-file",
    input.cookiesFile,
    "--headers-file",
    input.headersFile,
  ];

  if (input.headful) {
    args.splice(1, 0, "--headful");
  }

  const proc = spawnSync(input.sessionPython, args, { stdio: "inherit" });
  if (proc.error) {
    return { ok: false, detail: proc.error.message };
  }
  if (proc.status !== 0) {
    return { ok: false, detail: `exit_status_${proc.status ?? "unknown"}` };
  }
  return { ok: true, detail: "ok" };
}

function loadJsonFile(filePath: string): JsonObj {
  const raw = fs.readFileSync(filePath, "utf-8");
  const parsed = JSON.parse(raw) as unknown;
  const rec = asRecord(parsed);
  if (!rec) {
    throw new Error(`JSON file is not an object: ${filePath}`);
  }
  return rec;
}

function parseStoreMappingPayload(payload: JsonObj): MappingStore[] {
  const rows: MappingStore[] = [];

  for (const [org, listValue] of Object.entries(payload)) {
    const list = asArray(listValue);
    if (!list) continue;

    for (const rowValue of list) {
      const row = asRecord(rowValue);
      if (!row) continue;
      const ssPK = toPositiveInt(row.ssPK);
      const storeKey = normalizeStoreKey(row.store_id);
      if (!ssPK || !storeKey) continue;
      rows.push({ ssPK, storeKey, org });
    }
  }

  const deduped = dedupeByKey(rows, (r) => `${r.ssPK}|${r.storeKey}`);
  deduped.sort((a, b) => a.storeKey.localeCompare(b.storeKey));
  return deduped;
}

function loadStoreMapping(filePath: string): MappingStore[] {
  const payload = loadJsonFile(filePath);
  return parseStoreMappingPayload(payload);
}

function mappingFromSessionPayload(
  payload: PlumSessionPayload,
): MappingStore[] {
  const rows: MappingStore[] = [];
  for (const store of payload.stores || []) {
    const ssPK = toPositiveInt(store.ssPK);
    const storeKey = normalizeStoreKey(store.store_id);
    const org = asString(store.org) || "rusty";
    if (!ssPK || !storeKey) continue;
    rows.push({ ssPK, storeKey, org });
  }
  const deduped = dedupeByKey(rows, (r) => `${r.ssPK}|${r.storeKey}`);
  deduped.sort((a, b) => a.storeKey.localeCompare(b.storeKey));
  return deduped;
}

function loadAuthArtifacts(
  cookiesFile: string,
  headersFile: string,
): AuthArtifacts {
  const cookies = loadJsonFile(cookiesFile);
  const headers = loadJsonFile(headersFile);

  const selectedMeta = parseSelectedApp(cookies.selectedApp);
  const csrf =
    asString(headers.csrf) || asString(cookies.csrf) || asString(headers.CSRF);
  const headerHost = asString(headers.host).toLowerCase() || null;
  const inferredHost = inferHostFromCookies(cookies);

  return { cookies, headers, selectedMeta, csrf, headerHost, inferredHost };
}

function toJsonObjRecord(value: Record<string, string> | undefined): JsonObj {
  const out: JsonObj = {};
  if (!value) return out;
  for (const [key, val] of Object.entries(value)) {
    out[key] = val;
  }
  return out;
}

function loadAuthArtifactsFromSessionPayload(
  payload: PlumSessionPayload,
): AuthArtifacts {
  const cookies = toJsonObjRecord(payload.cookies);
  const headers = toJsonObjRecord(payload.headers);

  const selectedMeta = parseSelectedApp(cookies.selectedApp);
  const csrf =
    asString(headers.csrf) || asString(cookies.csrf) || asString(headers.CSRF);
  const headerHost = asString(headers.host).toLowerCase() || null;
  const inferredHost = inferHostFromCookies(cookies);

  return { cookies, headers, selectedMeta, csrf, headerHost, inferredHost };
}

async function createRun(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  triggerType: IngestionTriggerType;
}): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `
      INSERT INTO public.plum_invoice_ingestion_runs
      (
        brand_key,
        trigger_type,
        target_start_date,
        target_end_date,
        status,
        requested_by_user_id,
        created_at,
        source_used,
        failed_rows,
        upserted_rows
      )
      VALUES
      (
        $1,
        $2,
        $3::date,
        $4::date,
        'pending',
        NULL,
        now(),
        'plum_pos',
        '[]'::jsonb,
        '[]'::jsonb
      )
      RETURNING id
    `,
    [input.brandKey, input.triggerType, input.startDate, input.endDate],
  );

  return rows[0].id;
}

async function markRunRunning(runId: number): Promise<void> {
  await pool.query(
    `
      UPDATE public.plum_invoice_ingestion_runs
      SET status = 'running', started_at = now()
      WHERE id = $1
    `,
    [runId],
  );
}

async function updateRunProgress(
  runId: number,
  progress: RunProgress,
): Promise<void> {
  await pool.query(
    `
      UPDATE public.plum_invoice_ingestion_runs
      SET
        rows_attempted = $2,
        rows_upserted = $3,
        rows_failed = $4,
        failed_rows = $5::jsonb,
        upserted_rows = $6::jsonb
      WHERE id = $1
    `,
    [
      runId,
      progress.rowsAttempted,
      progress.rowsUpserted,
      progress.rowsFailed,
      JSON.stringify(progress.failedRows),
      JSON.stringify(progress.upsertedRows),
    ],
  );
}

async function markRunSucceeded(
  runId: number,
  progress: RunProgress,
): Promise<void> {
  await pool.query(
    `
      UPDATE public.plum_invoice_ingestion_runs
      SET
        status = 'succeeded',
        finished_at = now(),
        rows_attempted = $2,
        rows_upserted = $3,
        rows_failed = $4,
        failed_rows = $5::jsonb,
        upserted_rows = $6::jsonb,
        error_text = NULL
      WHERE id = $1
    `,
    [
      runId,
      progress.rowsAttempted,
      progress.rowsUpserted,
      progress.rowsFailed,
      JSON.stringify(progress.failedRows),
      JSON.stringify(progress.upsertedRows),
    ],
  );
}

async function markRunFailed(
  runId: number,
  progress: RunProgress,
  errorText: string,
): Promise<void> {
  await pool.query(
    `
      UPDATE public.plum_invoice_ingestion_runs
      SET
        status = 'failed',
        finished_at = now(),
        rows_attempted = $2,
        rows_upserted = $3,
        rows_failed = $4,
        failed_rows = $5::jsonb,
        upserted_rows = $6::jsonb,
        error_text = $7
      WHERE id = $1
    `,
    [
      runId,
      progress.rowsAttempted,
      progress.rowsUpserted,
      progress.rowsFailed,
      JSON.stringify(progress.failedRows),
      JSON.stringify(progress.upsertedRows),
      errorText.slice(0, 2000),
    ],
  );

  await sendRustyFailureAlert({
    source: "plum_invoice_ingestion_run_failed",
    summary: "Invoice ingestion run failed",
    detail: errorText.slice(0, 2000),
    metadata: {
      runId,
      rowsAttempted: progress.rowsAttempted,
      rowsUpserted: progress.rowsUpserted,
      rowsFailed: progress.rowsFailed,
    },
    dedupeKey: `plum_invoice_ingestion_run_failed:${runId}`,
  });
}

async function upsertInvoiceRows(
  client: PoolClient,
  rows: InvoiceHeaderRow[],
  runId: number,
): Promise<number> {
  if (rows.length === 0) return 0;

  const sql = `
    WITH src AS (
      SELECT *
      FROM jsonb_to_recordset($1::jsonb) AS x(
        brand_key text,
        store_id bigint,
        business_date date,
        receive_date date,
        invoice_pk bigint,
        invoice_num text,
        supplier_id text,
        supplier_name text,
        po_number text,
        status text,
        connector_pk bigint,
        poll_seq_no bigint,
        no_of_items integer,
        no_of_credit_memo integer,
        rec_inv_amt numeric,
        dvl_total_amount numeric,
        ttl_credit_amount numeric,
        is_e_vendor boolean,
        is_delivery_in_future boolean,
        is_show_dvl_date boolean,
        is_manual boolean,
        can_delete_manual boolean,
        show_mismatch boolean,
        is_attachment_attached boolean,
        constructed_at_text text,
        last_updated_at_text text,
        scraped_at timestamptz,
        no_data boolean,
        source text,
        raw_payload jsonb
      )
    )
    INSERT INTO public.plum_daily_store_invoices
      (
        brand_key,
        store_id,
        business_date,
        receive_date,
        invoice_pk,
        invoice_num,
        supplier_id,
        supplier_name,
        po_number,
        status,
        connector_pk,
        poll_seq_no,
        no_of_items,
        no_of_credit_memo,
        rec_inv_amt,
        dvl_total_amount,
        ttl_credit_amount,
        is_e_vendor,
        is_delivery_in_future,
        is_show_dvl_date,
        is_manual,
        can_delete_manual,
        show_mismatch,
        is_attachment_attached,
        constructed_at_text,
        last_updated_at_text,
        scraped_at,
        no_data,
        source,
        source_active,
        last_seen_invoice_run_id,
        source_removed_at,
        raw_payload
      )
    SELECT
      brand_key,
      store_id,
      business_date,
      receive_date,
      invoice_pk,
      invoice_num,
      supplier_id,
      supplier_name,
      po_number,
      status,
      connector_pk,
      poll_seq_no,
      no_of_items,
      no_of_credit_memo,
      rec_inv_amt,
      dvl_total_amount,
      ttl_credit_amount,
      is_e_vendor,
      is_delivery_in_future,
      is_show_dvl_date,
      is_manual,
      can_delete_manual,
      show_mismatch,
      is_attachment_attached,
      constructed_at_text,
      last_updated_at_text,
      scraped_at,
      no_data,
      source,
      true,
      $2::bigint,
      NULL,
      raw_payload
    FROM src
    ON CONFLICT (brand_key, store_id, invoice_pk)
    DO UPDATE SET
      business_date          = EXCLUDED.business_date,
      receive_date           = EXCLUDED.receive_date,
      invoice_num            = EXCLUDED.invoice_num,
      supplier_id            = EXCLUDED.supplier_id,
      supplier_name          = EXCLUDED.supplier_name,
      po_number              = EXCLUDED.po_number,
      status                 = EXCLUDED.status,
      connector_pk           = EXCLUDED.connector_pk,
      poll_seq_no            = EXCLUDED.poll_seq_no,
      no_of_items            = EXCLUDED.no_of_items,
      no_of_credit_memo      = EXCLUDED.no_of_credit_memo,
      rec_inv_amt            = EXCLUDED.rec_inv_amt,
      dvl_total_amount       = EXCLUDED.dvl_total_amount,
      ttl_credit_amount      = EXCLUDED.ttl_credit_amount,
      is_e_vendor            = EXCLUDED.is_e_vendor,
      is_delivery_in_future  = EXCLUDED.is_delivery_in_future,
      is_show_dvl_date       = EXCLUDED.is_show_dvl_date,
      is_manual              = EXCLUDED.is_manual,
      can_delete_manual      = EXCLUDED.can_delete_manual,
      show_mismatch          = EXCLUDED.show_mismatch,
      is_attachment_attached = EXCLUDED.is_attachment_attached,
      constructed_at_text    = EXCLUDED.constructed_at_text,
      last_updated_at_text   = EXCLUDED.last_updated_at_text,
      scraped_at             = EXCLUDED.scraped_at,
      no_data                = EXCLUDED.no_data,
      source                 = EXCLUDED.source,
      source_active          = true,
      last_seen_invoice_run_id = EXCLUDED.last_seen_invoice_run_id,
      source_removed_at      = NULL,
      raw_payload            = COALESCE(EXCLUDED.raw_payload, public.plum_daily_store_invoices.raw_payload),
      updated_at             = now()
    WHERE public.plum_daily_store_invoices.no_data = true
       OR EXCLUDED.no_data = false
    RETURNING id
  `;

  const result = await client.query<{ id: number }>(sql, [
    JSON.stringify(rows),
    runId,
  ]);
  return result.rowCount ?? 0;
}

async function deactivateStoreInvoiceRange(
  client: PoolClient,
  brandKey: string,
  storeId: number,
  startDate: string,
  endDate: string,
): Promise<void> {
  await client.query(
    `
      UPDATE public.plum_daily_store_invoice_items
      SET
        source_active = false,
        source_removed_at = now(),
        updated_at = now()
      WHERE brand_key = $1
        AND store_id = $2
        AND business_date BETWEEN $3::date AND $4::date
        AND source_active = true
    `,
    [brandKey, storeId, startDate, endDate],
  );

  await client.query(
    `
      UPDATE public.plum_daily_store_invoices
      SET
        source_active = false,
        source_removed_at = now(),
        updated_at = now()
      WHERE brand_key = $1
        AND store_id = $2
        AND business_date BETWEEN $3::date AND $4::date
        AND source_active = true
    `,
    [brandKey, storeId, startDate, endDate],
  );
}

async function upsertItemRows(
  client: PoolClient,
  rows: InvoiceItemRow[],
  runId: number,
): Promise<number> {
  if (rows.length === 0) return 0;

  const sql = `
    WITH src AS (
      SELECT *
      FROM jsonb_to_recordset($1::jsonb) AS x(
        brand_key text,
        store_id bigint,
        business_date date,
        receive_date date,
        invoice_pk bigint,
        invoice_line_pk bigint,
        invoice_num text,
        invoice_type text,
        invoice_status text,
        invoice_po_number text,
        is_credit_invoice boolean,
        is_posted boolean,
        eo_site_vit_pk bigint,
        unique_key text,
        sku_number text,
        item_name text,
        cust_ing_catgry_name text,
        case_unit_str text,
        case_description text,
        rpt_unit_desc text,
        ordered_unit text,
        item_unit_detail text,
        vit_unit_detail text,
        obj_url text,
        ordered_qnt numeric,
        shipped_qnt numeric,
        received_qnt numeric,
        shipped_base_unit_qty numeric,
        received_base_unit_qty numeric,
        shipped_rpt_unit_qty numeric,
        received_rpt_unit_qty numeric,
        num_base_units_per_case numeric,
        num_rpt_units_per_case numeric,
        conv_value numeric,
        unit_price numeric,
        base_price numeric,
        ui_item_price numeric,
        dvl_cost numeric,
        total_price numeric,
        unit_taxes numeric,
        base_unit_tax numeric,
        is_ack_exp_for_invoice boolean,
        is_catch_item boolean,
        is_lto_item boolean,
        is_new_case_unit boolean,
        is_tax_based boolean,
        scraped_at timestamptz,
        no_data boolean,
        source text,
        raw_payload jsonb
      )
    )
    INSERT INTO public.plum_daily_store_invoice_items
      (
        brand_key,
        store_id,
        business_date,
        receive_date,
        invoice_pk,
        invoice_line_pk,
        invoice_num,
        invoice_type,
        invoice_status,
        invoice_po_number,
        is_credit_invoice,
        is_posted,
        eo_site_vit_pk,
        unique_key,
        sku_number,
        item_name,
        cust_ing_catgry_name,
        case_unit_str,
        case_description,
        rpt_unit_desc,
        ordered_unit,
        item_unit_detail,
        vit_unit_detail,
        obj_url,
        ordered_qnt,
        shipped_qnt,
        received_qnt,
        shipped_base_unit_qty,
        received_base_unit_qty,
        shipped_rpt_unit_qty,
        received_rpt_unit_qty,
        num_base_units_per_case,
        num_rpt_units_per_case,
        conv_value,
        unit_price,
        base_price,
        ui_item_price,
        dvl_cost,
        total_price,
        unit_taxes,
        base_unit_tax,
        is_ack_exp_for_invoice,
        is_catch_item,
        is_lto_item,
        is_new_case_unit,
        is_tax_based,
        scraped_at,
        no_data,
        source,
        source_active,
        last_seen_invoice_run_id,
        source_removed_at,
        raw_payload
      )
    SELECT
      brand_key,
      store_id,
      business_date,
      receive_date,
      invoice_pk,
      invoice_line_pk,
      invoice_num,
      invoice_type,
      invoice_status,
      invoice_po_number,
      is_credit_invoice,
      is_posted,
      eo_site_vit_pk,
      unique_key,
      sku_number,
      item_name,
      cust_ing_catgry_name,
      case_unit_str,
      case_description,
      rpt_unit_desc,
      ordered_unit,
      item_unit_detail,
      vit_unit_detail,
      obj_url,
      ordered_qnt,
      shipped_qnt,
      received_qnt,
      shipped_base_unit_qty,
      received_base_unit_qty,
      shipped_rpt_unit_qty,
      received_rpt_unit_qty,
      num_base_units_per_case,
      num_rpt_units_per_case,
      conv_value,
      unit_price,
      base_price,
      ui_item_price,
      dvl_cost,
      total_price,
      unit_taxes,
      base_unit_tax,
      is_ack_exp_for_invoice,
      is_catch_item,
      is_lto_item,
      is_new_case_unit,
      is_tax_based,
      scraped_at,
      no_data,
      source,
      true,
      $2::bigint,
      NULL,
      raw_payload
    FROM src
    ON CONFLICT (brand_key, store_id, invoice_line_pk)
    DO UPDATE SET
      business_date           = EXCLUDED.business_date,
      receive_date            = EXCLUDED.receive_date,
      invoice_pk              = EXCLUDED.invoice_pk,
      invoice_num             = EXCLUDED.invoice_num,
      invoice_type            = EXCLUDED.invoice_type,
      invoice_status          = EXCLUDED.invoice_status,
      invoice_po_number       = EXCLUDED.invoice_po_number,
      is_credit_invoice       = EXCLUDED.is_credit_invoice,
      is_posted               = EXCLUDED.is_posted,
      eo_site_vit_pk          = EXCLUDED.eo_site_vit_pk,
      unique_key              = EXCLUDED.unique_key,
      sku_number              = EXCLUDED.sku_number,
      item_name               = EXCLUDED.item_name,
      cust_ing_catgry_name    = EXCLUDED.cust_ing_catgry_name,
      case_unit_str           = EXCLUDED.case_unit_str,
      case_description        = EXCLUDED.case_description,
      rpt_unit_desc           = EXCLUDED.rpt_unit_desc,
      ordered_unit            = EXCLUDED.ordered_unit,
      item_unit_detail        = EXCLUDED.item_unit_detail,
      vit_unit_detail         = EXCLUDED.vit_unit_detail,
      obj_url                 = EXCLUDED.obj_url,
      ordered_qnt             = EXCLUDED.ordered_qnt,
      shipped_qnt             = EXCLUDED.shipped_qnt,
      received_qnt            = EXCLUDED.received_qnt,
      shipped_base_unit_qty   = EXCLUDED.shipped_base_unit_qty,
      received_base_unit_qty  = EXCLUDED.received_base_unit_qty,
      shipped_rpt_unit_qty    = EXCLUDED.shipped_rpt_unit_qty,
      received_rpt_unit_qty   = EXCLUDED.received_rpt_unit_qty,
      num_base_units_per_case = EXCLUDED.num_base_units_per_case,
      num_rpt_units_per_case  = EXCLUDED.num_rpt_units_per_case,
      conv_value              = EXCLUDED.conv_value,
      unit_price              = EXCLUDED.unit_price,
      base_price              = EXCLUDED.base_price,
      ui_item_price           = EXCLUDED.ui_item_price,
      dvl_cost                = EXCLUDED.dvl_cost,
      total_price             = EXCLUDED.total_price,
      unit_taxes              = EXCLUDED.unit_taxes,
      base_unit_tax           = EXCLUDED.base_unit_tax,
      is_ack_exp_for_invoice  = EXCLUDED.is_ack_exp_for_invoice,
      is_catch_item           = EXCLUDED.is_catch_item,
      is_lto_item             = EXCLUDED.is_lto_item,
      is_new_case_unit        = EXCLUDED.is_new_case_unit,
      is_tax_based            = EXCLUDED.is_tax_based,
      scraped_at              = EXCLUDED.scraped_at,
      no_data                 = EXCLUDED.no_data,
      source                  = EXCLUDED.source,
      source_active           = true,
      last_seen_invoice_run_id = EXCLUDED.last_seen_invoice_run_id,
      source_removed_at       = NULL,
      raw_payload             = COALESCE(EXCLUDED.raw_payload, public.plum_daily_store_invoice_items.raw_payload),
      updated_at              = now()
    WHERE public.plum_daily_store_invoice_items.no_data = true
       OR EXCLUDED.no_data = false
    RETURNING id
  `;

  const result = await client.query<{ id: number }>(sql, [
    JSON.stringify(rows),
    runId,
  ]);
  return result.rowCount ?? 0;
}

async function upsertSupplierRows(
  client: PoolClient,
  rows: SupplierRow[],
): Promise<number> {
  if (rows.length === 0) return 0;

  const sql = `
    WITH src AS (
      SELECT *
      FROM jsonb_to_recordset($1::jsonb) AS x(
        brand_key text,
        store_id bigint,
        supplier_pk bigint,
        vendor_pk bigint,
        supplier_name text,
        supplier_identifier text,
        vendor_type integer,
        is_active boolean,
        is_item_level_tax boolean,
        is_auto_credit_gen boolean,
        is_allow_edit_tax boolean,
        is_allow_edit_price boolean,
        active_vit_count integer,
        active_item_count integer,
        item_count integer,
        scraped_at timestamptz,
        source text,
        raw_payload jsonb
      )
    )
    INSERT INTO public.plum_store_invoice_suppliers
      (
        brand_key,
        store_id,
        supplier_pk,
        vendor_pk,
        supplier_name,
        supplier_identifier,
        vendor_type,
        is_active,
        is_item_level_tax,
        is_auto_credit_gen,
        is_allow_edit_tax,
        is_allow_edit_price,
        active_vit_count,
        active_item_count,
        item_count,
        scraped_at,
        source,
        raw_payload
      )
    SELECT
      brand_key,
      store_id,
      supplier_pk,
      vendor_pk,
      supplier_name,
      supplier_identifier,
      vendor_type,
      is_active,
      is_item_level_tax,
      is_auto_credit_gen,
      is_allow_edit_tax,
      is_allow_edit_price,
      active_vit_count,
      active_item_count,
      item_count,
      scraped_at,
      source,
      raw_payload
    FROM src
    ON CONFLICT (brand_key, store_id, supplier_pk)
    DO UPDATE SET
      vendor_pk          = EXCLUDED.vendor_pk,
      supplier_name      = EXCLUDED.supplier_name,
      supplier_identifier= EXCLUDED.supplier_identifier,
      vendor_type        = EXCLUDED.vendor_type,
      is_active          = EXCLUDED.is_active,
      is_item_level_tax  = EXCLUDED.is_item_level_tax,
      is_auto_credit_gen = EXCLUDED.is_auto_credit_gen,
      is_allow_edit_tax  = EXCLUDED.is_allow_edit_tax,
      is_allow_edit_price= EXCLUDED.is_allow_edit_price,
      active_vit_count   = EXCLUDED.active_vit_count,
      active_item_count  = EXCLUDED.active_item_count,
      item_count         = EXCLUDED.item_count,
      scraped_at         = EXCLUDED.scraped_at,
      source             = EXCLUDED.source,
      raw_payload        = COALESCE(EXCLUDED.raw_payload, public.plum_store_invoice_suppliers.raw_payload),
      updated_at         = now()
    RETURNING id
  `;

  const result = await client.query<{ id: number }>(sql, [
    JSON.stringify(rows),
  ]);
  return result.rowCount ?? 0;
}

function invoiceObservationKey(context: InvoiceObservationContext): string {
  return [
    "plum-invoice",
    context.runId,
    context.storeId,
    context.startDate,
    context.endDate,
  ].join(":");
}

async function recordFailedInvoiceObservation(
  context: InvoiceObservationContext | null,
  input: {
    errorCode: string;
    errorDetail: string;
    httpStatus?: number | null;
    hostUsed?: string | null;
  },
): Promise<void> {
  if (!context) return;

  try {
    await upsertMetricIngestionObservation({
      observationKey: invoiceObservationKey(context),
      brandKey: context.brandKey,
      storeId: context.storeId,
      metricType: "invoice_purchases",
      sourceSystem: "plum_pos",
      requestedStartDate: context.startDate,
      requestedEndDate: context.endDate,
      outcome: "failed",
      recordsReceived: 0,
      recordsUpserted: 0,
      httpStatus: input.httpStatus ?? null,
      sourceRunType: context.triggerType,
      sourceRunId: context.runId,
      errorCode: input.errorCode,
      errorDetail: input.errorDetail.slice(0, 2000),
      attemptedAt: context.attemptedAt,
      completedAt: new Date(),
      metadata: {
        ssPK: context.ssPK,
        storeKey: context.storeKey,
        hostUsed: input.hostUsed ?? null,
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(
      `[backfill:plum:invoices] store=${context.storeKey} metric_observation_failed detail=${detail}`,
    );
  }
}

async function upsertStoreInvoiceData(input: {
  brandKey: string;
  storeId: number;
  startDate: string;
  endDate: string;
  runId: number;
  observation: InvoiceObservationContext & {
    httpStatus: number;
    hostUsed: string;
    parseWarnings: string[];
  };
  invoiceRows: InvoiceHeaderRow[];
  itemRows: InvoiceItemRow[];
  supplierRows: SupplierRow[];
}): Promise<{ invoices: number; items: number; suppliers: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // The source response is authoritative only after it has passed HTTP, JSON,
    // and payload-shape validation. Soft-deactivate the requested range first,
    // then reactivate exactly what this successful response returned.
    await deactivateStoreInvoiceRange(
      client,
      input.brandKey,
      input.storeId,
      input.startDate,
      input.endDate,
    );
    const invoices = await upsertInvoiceRows(
      client,
      input.invoiceRows,
      input.runId,
    );
    const items = await upsertItemRows(client, input.itemRows, input.runId);
    const suppliers = await upsertSupplierRows(client, input.supplierRows);

    // Commit the source facts and their normalized extraction evidence as one
    // unit. A valid empty response remains success_empty, but it does not count
    // as invoice activity in the reliability evaluator.
    await upsertMetricIngestionObservation({
      observationKey: invoiceObservationKey(input.observation),
      brandKey: input.brandKey,
      storeId: input.storeId,
      metricType: "invoice_purchases",
      sourceSystem: "plum_pos",
      requestedStartDate: input.startDate,
      requestedEndDate: input.endDate,
      outcome: input.invoiceRows.length > 0 ? "success_data" : "success_empty",
      recordsReceived: input.invoiceRows.length,
      recordsUpserted: invoices,
      httpStatus: input.observation.httpStatus,
      sourceRunType: input.observation.triggerType,
      sourceRunId: input.runId,
      attemptedAt: input.observation.attemptedAt,
      completedAt: new Date(),
      metadata: {
        ssPK: input.observation.ssPK,
        storeKey: input.observation.storeKey,
        hostUsed: input.observation.hostUsed,
        itemRecordsReceived: input.itemRows.length,
        itemRecordsUpserted: items,
        supplierRecordsReceived: input.supplierRows.length,
        supplierRecordsUpserted: suppliers,
        parseWarnings: input.observation.parseWarnings,
      },
      client,
    });

    await client.query("COMMIT");
    return { invoices, items, suppliers };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCli(): CliOptions {
  const args = process.argv.slice(2);

  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    console.log(`
Backfill Plum invoice history for all mapped stores into Neon.

Usage:
  npm run backfill:plum-invoices -- --start-date 2025-01-01 --end-date 2026-04-03

Options:
  --brand-key <value>           default: ${BRAND_KEY_DEFAULT}
  --start-date YYYY-MM-DD       default: ${DEFAULT_START_DATE}
  --end-date YYYY-MM-DD         default: today in ${DEFAULT_TIMEZONE}
  --trigger-type <value>        manual|scheduled|backfill (default: backfill)
  --host <gcpu host>            optional override (e.g. gcpu1.plumpos.com)
  --cookies-file <path>         default: ../plum_scraping/data/cookies.json
  --headers-file <path>         default: ../plum_scraping/data/headers.json
  --store-mapping-file <path>   default: ../plum_scraping/data/plum_store_mapping.json
  --refresh-on-401              run plum session helper once on first 401 (default: on)
  --session-helper-path <path>  default: ../plum_scraping/scripts/plumpos_get_session_chrome.py
  --session-python <path>       default: ../.venv-plum/bin/python or python3
  --session-org <value>         default: rusty
  --session-headful             launch visible browser for session refresh (default: on)
  --bootstrap-from-host         derive cookies + mapping from Plum host-service daily-flash response
  --host-snapshot-date <date>   date used for host bootstrap (default: start-date)
  --timeout-ms <n>              default: 120000
  --sleep-ms <n>                default: 0
  --limit-stores <n>            optional first N stores (testing)
  --dry-run                     fetch + parse only, skip DB writes
  --debug                       print extra diagnostics
`);
    process.exit(0);
  }

  const brandKey = parseArgValue(args, "--brand-key") || BRAND_KEY_DEFAULT;
  const startDate = parseArgValue(args, "--start-date") || DEFAULT_START_DATE;
  const endDate =
    parseArgValue(args, "--end-date") || getTodayInTimezone(DEFAULT_TIMEZONE);
  const timeoutMs = parseIntOrDefault(
    parseArgValue(args, "--timeout-ms"),
    120_000,
  );
  const sleepMs = parseIntOrDefault(parseArgValue(args, "--sleep-ms"), 0);
  const limitStores = parseNullablePositiveInt(
    parseArgValue(args, "--limit-stores"),
  );
  const hostSnapshotBusiDate =
    parseArgValue(args, "--host-snapshot-date") || startDate;

  assertYmd(startDate, "start-date");
  assertYmd(endDate, "end-date");
  assertYmd(hostSnapshotBusiDate, "host-snapshot-date");
  if (startDate > endDate) {
    throw new Error("start-date must be <= end-date");
  }

  return {
    brandKey,
    startDate,
    endDate,
    triggerType: parseTriggerType(parseArgValue(args, "--trigger-type")),
    timeoutMs,
    sleepMs,
    dryRun: hasFlag(args, "--dry-run"),
    debug: hasFlag(args, "--debug"),
    host: parseArgValue(args, "--host"),
    cookiesFile:
      parseArgValue(args, "--cookies-file") ||
      resolveDefaultDataPath("cookies.json"),
    headersFile:
      parseArgValue(args, "--headers-file") ||
      resolveDefaultDataPath("headers.json"),
    storeMappingFile:
      parseArgValue(args, "--store-mapping-file") ||
      resolveDefaultDataPath("plum_store_mapping.json"),
    limitStores,
    refreshOn401: !hasFlag(args, "--no-refresh-on-401"),
    sessionHelperPath:
      parseArgValue(args, "--session-helper-path") ||
      resolveDefaultScriptPath("plumpos_get_session_chrome.py"),
    sessionPython:
      parseArgValue(args, "--session-python") || resolveDefaultSessionPython(),
    sessionOrg: parseArgValue(args, "--session-org") || "rusty",
    sessionHeadful: !hasFlag(args, "--no-session-headful"),
    bootstrapFromHost: hasFlag(args, "--bootstrap-from-host"),
    hostSnapshotBusiDate,
  };
}

async function runBackfillWithOptions(opts: CliOptions): Promise<void> {
  await ensureInvoiceTablesExist();

  const progress: RunProgress = {
    rowsAttempted: 0,
    rowsUpserted: 0,
    rowsFailed: 0,
    failedRows: [],
    upsertedRows: [],
  };

  let runId: number | null = null;
  if (!opts.dryRun) {
    runId = await createRun({
      brandKey: opts.brandKey,
      startDate: opts.startDate,
      endDate: opts.endDate,
      triggerType: opts.triggerType,
    });
    await markRunRunning(runId);
    console.log(`[backfill:plum:invoices] run_id=${runId} started`);
  }

  let mappingRows: MappingStore[] = [];
  let currentAuth: AuthArtifacts;

  if (opts.bootstrapFromHost) {
    const bootstrapPayload = await runRustyPlumDailyFlashReport(
      opts.hostSnapshotBusiDate,
    );
    mappingRows = mappingFromSessionPayload(bootstrapPayload);
    if (mappingRows.length === 0) {
      throw new Error(
        `host bootstrap returned zero store mappings for ${opts.hostSnapshotBusiDate}`,
      );
    }
    currentAuth = loadAuthArtifactsFromSessionPayload(bootstrapPayload);
  } else {
    mappingRows = loadStoreMapping(opts.storeMappingFile);
    currentAuth = loadAuthArtifacts(opts.cookiesFile, opts.headersFile);
  }

  if (mappingRows.length === 0) {
    throw new Error(
      "No valid ssPK store mappings resolved for invoice ingestion",
    );
  }

  const storeMap = await lookupStoreIdByNormalizedKey(opts.brandKey);
  const storeJobs: StoreJob[] = [];
  const unresolvedMappings: MappingStore[] = [];

  for (const row of mappingRows) {
    const dbStoreId = storeMap.get(row.storeKey);
    if (!dbStoreId) {
      unresolvedMappings.push(row);
      continue;
    }
    storeJobs.push({
      ssPK: row.ssPK,
      storeKey: row.storeKey,
      org: row.org,
      dbStoreId,
    });
  }

  if (storeJobs.length === 0) {
    throw new Error(
      `No mapped stores matched DB stores for brand ${opts.brandKey}. unresolved=${unresolvedMappings.length}`,
    );
  }

  const jobs =
    opts.limitStores && opts.limitStores > 0
      ? storeJobs.slice(0, opts.limitStores)
      : storeJobs;

  let cookieHeader = buildCookieHeader(currentAuth.cookies);
  if (!cookieHeader) {
    if (opts.bootstrapFromHost) {
      throw new Error(
        "host bootstrap returned empty cookies; cannot build Cookie header",
      );
    }
    throw new Error("cookies file produced an empty Cookie header");
  }

  let primaryHost = (
    opts.host ||
    currentAuth.headerHost ||
    currentAuth.inferredHost ||
    "gcpu2.plumpos.com"
  ).toLowerCase();
  let secondaryHost = fallbackHost(primaryHost);

  let canRefreshOn401 = opts.refreshOn401;
  if (
    canRefreshOn401 &&
    !opts.bootstrapFromHost &&
    !fs.existsSync(opts.sessionHelperPath)
  ) {
    canRefreshOn401 = false;
    console.warn(
      `[backfill:plum:invoices] warning session helper not found at ${opts.sessionHelperPath}; disabling --refresh-on-401`,
    );
  }

  let sessionRefreshed = false;
  let sessionRefreshAttempted = false;

  console.log(
    `[backfill:plum:invoices] brand=${opts.brandKey} range=${opts.startDate}..${opts.endDate} stores=${jobs.length} dry_run=${opts.dryRun}`,
  );
  console.log(
    `[backfill:plum:invoices] host_primary=${primaryHost} host_secondary=${secondaryHost ?? "none"} cookies=${opts.cookiesFile} refresh_on_401=${canRefreshOn401}`,
  );
  if (opts.bootstrapFromHost) {
    console.log(
      `[backfill:plum:invoices] bootstrap_from_host=true host_snapshot_date=${opts.hostSnapshotBusiDate}`,
    );
  }

  if (unresolvedMappings.length > 0) {
    console.warn(
      `[backfill:plum:invoices] warning unresolved_mappings=${unresolvedMappings.length} (not in stores table for ${opts.brandKey})`,
    );
  }

  try {
    for (let idx = 0; idx < jobs.length; idx += 1) {
      const job = jobs[idx];
      const progressLabel = `${idx + 1}/${jobs.length}`;
      progress.rowsAttempted += 1;
      const attemptedAt = new Date();
      const observationContext: InvoiceObservationContext | null = runId
        ? {
            runId,
            triggerType: opts.triggerType,
            brandKey: opts.brandKey,
            storeId: job.dbStoreId,
            storeKey: job.storeKey,
            ssPK: job.ssPK,
            startDate: opts.startDate,
            endDate: opts.endDate,
            attemptedAt,
          }
        : null;

      let requestBody = buildInvoiceRequestBody({
        ssPK: job.ssPK,
        selectedMeta: currentAuth.selectedMeta,
        startDateYmd: opts.startDate,
        endDateYmd: opts.endDate,
      });

      let httpResult: InvoiceHttpResult;
      try {
        httpResult = await requestInvoicesForStore({
          primaryHost,
          secondaryHost,
          cookieHeader,
          csrf: currentAuth.csrf,
          requestBody,
          timeoutMs: opts.timeoutMs,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: "request_failed",
          detail,
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} request_failed detail=${detail}`,
        );
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: "request_failed",
          errorDetail: detail,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      if (
        httpResult.statusCode === 401 &&
        canRefreshOn401 &&
        !sessionRefreshed &&
        !sessionRefreshAttempted
      ) {
        sessionRefreshAttempted = true;
        console.warn(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} received 401; refreshing Plum session...`,
        );

        const refreshHost = httpResult.hostUsed || primaryHost;
        let refreshedOk = false;
        let refreshedDetail = "";

        if (opts.bootstrapFromHost) {
          try {
            const bootstrapPayload = await runRustyPlumDailyFlashReport(
              opts.hostSnapshotBusiDate,
            );
            currentAuth = loadAuthArtifactsFromSessionPayload(bootstrapPayload);
            cookieHeader = buildCookieHeader(currentAuth.cookies);
            if (!cookieHeader) {
              throw new Error(
                "host bootstrap refresh returned an empty Cookie header",
              );
            }
            refreshedOk = true;
            refreshedDetail = "host_bootstrap_ok";
          } catch (err) {
            refreshedOk = false;
            refreshedDetail = err instanceof Error ? err.message : String(err);
          }
        } else {
          const refreshed = runSessionHelper({
            sessionPython: opts.sessionPython,
            sessionHelperPath: opts.sessionHelperPath,
            host: refreshHost,
            org: opts.sessionOrg,
            headful: opts.sessionHeadful,
            cookiesFile: opts.cookiesFile,
            headersFile: opts.headersFile,
          });
          refreshedOk = refreshed.ok;
          refreshedDetail = refreshed.detail;
          if (refreshedOk) {
            currentAuth = loadAuthArtifacts(opts.cookiesFile, opts.headersFile);
            cookieHeader = buildCookieHeader(currentAuth.cookies);
            if (!cookieHeader) {
              throw new Error(
                "session helper finished but cookies file produced an empty Cookie header",
              );
            }
          }
        }

        if (!refreshedOk) {
          console.error(
            `[backfill:plum:invoices] session refresh failed detail=${refreshedDetail}`,
          );
        } else {
          sessionRefreshed = true;

          if (!opts.host) {
            const nextPrimary = (
              currentAuth.headerHost ||
              currentAuth.inferredHost ||
              primaryHost
            ).toLowerCase();
            primaryHost = nextPrimary;
            secondaryHost = fallbackHost(primaryHost);
          }

          requestBody = buildInvoiceRequestBody({
            ssPK: job.ssPK,
            selectedMeta: currentAuth.selectedMeta,
            startDateYmd: opts.startDate,
            endDateYmd: opts.endDate,
          });

          try {
            httpResult = await requestInvoicesForStore({
              primaryHost,
              secondaryHost,
              cookieHeader,
              csrf: currentAuth.csrf,
              requestBody,
              timeoutMs: opts.timeoutMs,
            });
            console.log(
              `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} retry_after_refresh status=${httpResult.statusCode} host=${httpResult.hostUsed}`,
            );
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            progress.rowsFailed += 1;
            progress.failedRows.push({
              ssPK: job.ssPK,
              storeKey: job.storeKey,
              reason: "request_failed_after_refresh",
              detail,
            });
            console.error(
              `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} request_failed_after_refresh detail=${detail}`,
            );
            await recordFailedInvoiceObservation(observationContext, {
              errorCode: "request_failed_after_refresh",
              errorDetail: detail,
              hostUsed: refreshHost,
            });
            if (runId) await updateRunProgress(runId, progress);
            await sleep(opts.sleepMs);
            continue;
          }
        }
      }

      if (httpResult.statusCode !== 200) {
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: `http_${httpResult.statusCode}`,
          statusCode: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
          detail: summarizeBody(httpResult.bodyText),
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} status=${httpResult.statusCode} host=${httpResult.hostUsed}`,
        );
        if (opts.debug) {
          console.error(
            `[backfill:plum:invoices] body_preview=${summarizeBody(httpResult.bodyText)}`,
          );
        }
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: `http_${httpResult.statusCode}`,
          errorDetail: summarizeBody(httpResult.bodyText),
          httpStatus: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      if (!httpResult.payload) {
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: "invalid_json",
          hostUsed: httpResult.hostUsed,
          detail: summarizeBody(httpResult.bodyText),
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} invalid_json host=${httpResult.hostUsed}`,
        );
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: "invalid_json",
          errorDetail: summarizeBody(httpResult.bodyText),
          httpStatus: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      const parsed = parseStoreInvoicePayload({
        payload: httpResult.payload,
        brandKey: opts.brandKey,
        dbStoreId: job.dbStoreId,
        expectedStoreKey: job.storeKey,
        scrapedAtIso: new Date().toISOString(),
      });

      const missingInvoiceArray = parsed.parseWarnings.some((warning) =>
        warning.includes("missing eoDvlInvoiceArray"),
      );
      if (missingInvoiceArray) {
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: "missing_invoice_array",
          hostUsed: httpResult.hostUsed,
          detail: parsed.parseWarnings.join(" | ").slice(0, 300),
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} missing_invoice_array warnings=${parsed.parseWarnings.join("; ")}`,
        );
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: "missing_invoice_array",
          errorDetail: parsed.parseWarnings.join(" | "),
          httpStatus: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      if (!isInvoicePayloadAuthoritative(parsed.parseWarnings)) {
        const detail = parsed.parseWarnings.join(" | ");
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: "non_authoritative_invoice_payload",
          hostUsed: httpResult.hostUsed,
          detail: detail.slice(0, 300),
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} non_authoritative_invoice_payload warnings=${parsed.parseWarnings.join("; ")}`,
        );
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: "non_authoritative_invoice_payload",
          errorDetail: detail,
          httpStatus: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      if (opts.dryRun) {
        const warningSuffix =
          parsed.parseWarnings.length > 0
            ? ` warnings=${parsed.parseWarnings.join("; ")}`
            : "";
        console.log(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} dry_run invoices=${parsed.invoiceRows.length} items=${parsed.itemRows.length} suppliers=${parsed.supplierRows.length}${warningSuffix}`,
        );
        await sleep(opts.sleepMs);
        continue;
      }

      let upsertedCounts: {
        invoices: number;
        items: number;
        suppliers: number;
      };
      if (!observationContext) {
        throw new Error(
          "metric observation context missing while writing a non-dry invoice run",
        );
      }
      try {
        upsertedCounts = await upsertStoreInvoiceData({
          brandKey: opts.brandKey,
          storeId: job.dbStoreId,
          startDate: opts.startDate,
          endDate: opts.endDate,
          runId: runId!,
          observation: {
            ...observationContext,
            httpStatus: httpResult.statusCode,
            hostUsed: httpResult.hostUsed,
            parseWarnings: parsed.parseWarnings,
          },
          invoiceRows: parsed.invoiceRows,
          itemRows: parsed.itemRows,
          supplierRows: parsed.supplierRows,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        progress.rowsFailed += 1;
        progress.failedRows.push({
          ssPK: job.ssPK,
          storeKey: job.storeKey,
          reason: "db_upsert_failed",
          hostUsed: httpResult.hostUsed,
          detail,
        });
        console.error(
          `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} db_upsert_failed detail=${detail}`,
        );
        await recordFailedInvoiceObservation(observationContext, {
          errorCode: "db_upsert_failed",
          errorDetail: detail,
          httpStatus: httpResult.statusCode,
          hostUsed: httpResult.hostUsed,
        });
        if (runId) await updateRunProgress(runId, progress);
        await sleep(opts.sleepMs);
        continue;
      }

      const totalStoreUpserted =
        upsertedCounts.invoices +
        upsertedCounts.items +
        upsertedCounts.suppliers;
      progress.rowsUpserted += totalStoreUpserted;
      progress.upsertedRows.push({
        ssPK: job.ssPK,
        storeKey: job.storeKey,
        invoices: upsertedCounts.invoices,
        items: upsertedCounts.items,
        suppliers: upsertedCounts.suppliers,
        hostUsed: httpResult.hostUsed,
      });

      const warningSuffix =
        parsed.parseWarnings.length > 0
          ? ` warnings=${parsed.parseWarnings.join("; ")}`
          : "";

      console.log(
        `[backfill:plum:invoices] ${progressLabel} ssPK=${job.ssPK} store=${job.storeKey} host=${httpResult.hostUsed} invoices=${upsertedCounts.invoices} items=${upsertedCounts.items} suppliers=${upsertedCounts.suppliers}${warningSuffix}`,
      );

      if (runId) await updateRunProgress(runId, progress);
      await sleep(opts.sleepMs);
    }

    if (opts.dryRun) {
      console.log(
        `[backfill:plum:invoices] dry_run complete attempted=${progress.rowsAttempted} failed=${progress.rowsFailed}`,
      );
      return;
    }

    if (!runId) {
      throw new Error("run_id missing while finalizing non-dry run");
    }

    if (progress.rowsFailed > 0) {
      await markRunFailed(
        runId,
        progress,
        `partial failure: ${progress.rowsFailed} store(s) failed`,
      );
      console.error(
        `[backfill:plum:invoices] run_id=${runId} finished with failures attempted=${progress.rowsAttempted} upserted=${progress.rowsUpserted} failed=${progress.rowsFailed}`,
      );
      return;
    }

    await markRunSucceeded(runId, progress);
    console.log(
      `[backfill:plum:invoices] run_id=${runId} succeeded attempted=${progress.rowsAttempted} upserted=${progress.rowsUpserted} failed=${progress.rowsFailed}`,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (runId && !opts.dryRun) {
      await markRunFailed(runId, progress, detail);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const opts = parseCli();
  await runBackfillWithOptions(opts);
}

export async function runScheduledPlumInvoiceIngestion(
  targetDate: string,
): Promise<void> {
  // Re-read a rolling two-week window on every scheduled run. Invoice entry is
  // lumpy and can be corrected or posted several days late, so fetching only
  // yesterday cannot support the scorecard's 14-day activity requirement.
  await runPlumInvoiceIngestionForRange(
    shiftInvoiceDate(targetDate, -13),
    targetDate,
    "scheduled",
  );
}

export async function runManualPlumInvoiceIngestion(
  targetDate: string,
): Promise<void> {
  await runPlumInvoiceIngestionForRange(
    shiftInvoiceDate(targetDate, -13),
    targetDate,
    "manual",
  );
}

async function runPlumInvoiceIngestionForRange(
  startDate: string,
  endDate: string,
  triggerType: IngestionTriggerType,
): Promise<void> {
  assertYmd(startDate, "startDate");
  assertYmd(endDate, "endDate");
  if (startDate > endDate) {
    throw new Error("startDate must not be after endDate");
  }

  const opts: CliOptions = {
    brandKey: BRAND_KEY_DEFAULT,
    startDate,
    endDate,
    triggerType,
    timeoutMs: 120_000,
    sleepMs: 0,
    dryRun: false,
    debug: false,
    host: null,
    cookiesFile: resolveDefaultDataPath("cookies.json"),
    headersFile: resolveDefaultDataPath("headers.json"),
    storeMappingFile: resolveDefaultDataPath("plum_store_mapping.json"),
    limitStores: null,
    refreshOn401: true,
    sessionHelperPath: resolveDefaultScriptPath(
      "plumpos_get_session_chrome.py",
    ),
    sessionPython: resolveDefaultSessionPython(),
    sessionOrg: "rusty",
    sessionHeadful: true,
    bootstrapFromHost: true,
    hostSnapshotBusiDate: endDate,
  };

  await runBackfillWithOptions(opts);
}

if (require.main === module) {
  void main()
    .catch((err) => {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[backfill:plum:invoices] fatal=${detail}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end().catch(() => undefined);
    });
}
