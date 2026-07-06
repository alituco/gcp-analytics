import type {
  PlumSessionPayload,
  PlumStoreNetSales,
} from "./rustyPlumProxy.service";

type CookieJar = Map<string, string>;

const DEFAULT_BASE_URL = "https://rustytacobi.altametrics.com";
const DEFAULT_TIMEOUT_MS = 120_000;
const DATE_EPOCH_UTC_MS = Date.UTC(1984, 0, 20);
const REDIRECT_LIMIT = 5;

const DEFAULT_QUERY = {
  stype: 91,
  ident: 584,
  hier: 4,
  vw: 1,
  tint: 1,
} as const;

export class AltametricsIngestionTestError extends Error {
  statusCode: number;
  detail?: string;

  constructor(message: string, statusCode = 502, detail?: string) {
    super(message);
    this.name = "AltametricsIngestionTestError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

type ParsedAltametricsStore = {
  storeKey: string;
  storeIdNum: number | null;
  netSales: number;
  grossSales: number;
  tax: number;
  transCount: number;
  statusCode: "200" | "no_data";
};

function parseIntEnv(name: string, fallback: number): number {
  const raw = String(process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return n;
}

function parseTimeoutMsEnv(): number {
  const n = parseIntEnv("PLUM_ALTAMETRICS_TIMEOUT_MS", DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(n) || n < 5_000) return DEFAULT_TIMEOUT_MS;
  return n;
}

function resolveTimeoutMs(raw?: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.max(1_000, Math.floor(raw));
  }
  return parseTimeoutMsEnv();
}

function remainingTimeoutMs(deadlineAtMs: number, label: string): number {
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) {
    throw new AltametricsIngestionTestError(
      `${label} timed out`,
      504,
      "Altametrics fallback exceeded the caller timeout",
    );
  }
  return Math.max(1_000, Math.floor(remaining));
}

function normalizeBaseUrl(raw?: string): string {
  const candidate = (raw || DEFAULT_BASE_URL).trim();
  try {
    const url = new URL(candidate);
    return url.toString().replace(/\/+$/, "");
  } catch {
    throw new AltametricsIngestionTestError(
      "invalid Altametrics base URL configuration",
      500,
      "PLUM_ALTAMETRICS_BASE_URL must be a valid absolute URL",
    );
  }
}

function normalizeIsoDate(raw: string): string {
  const value = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (!isValidIsoDate(value)) {
      throw new AltametricsIngestionTestError(
        "invalid busi_date",
        400,
        "busi_date must be a valid calendar date",
      );
    }
    return value;
  }

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    const iso = `${value.slice(6, 10)}-${value.slice(0, 2)}-${value.slice(3, 5)}`;
    if (!isValidIsoDate(iso)) {
      throw new AltametricsIngestionTestError(
        "invalid busi_date",
        400,
        "busi_date must be a valid calendar date",
      );
    }
    return iso;
  }

  throw new AltametricsIngestionTestError(
    "invalid busi_date format",
    400,
    "busi_date must be YYYY-MM-DD or MM/DD/YYYY",
  );
}

function isValidIsoDate(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === iso;
}

function toAltametricsSerial(isoDate: string): number {
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  const day = Number.parseInt(isoDate.slice(8, 10), 10);
  const utc = Date.UTC(year, month - 1, day);
  return Math.floor((utc - DATE_EPOCH_UTC_MS) / 86_400_000);
}

function splitSetCookieHeader(value: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inExpires = false;

  for (let i = 0; i < value.length; i += 1) {
    const lowerSlice = value.slice(i).toLowerCase();
    if (lowerSlice.startsWith("expires=")) {
      inExpires = true;
      i += "expires=".length - 1;
      continue;
    }

    const ch = value[i];
    if (inExpires && ch === ";") {
      inExpires = false;
      continue;
    }

    if (ch === "," && !inExpires) {
      const rest = value.slice(i + 1);
      if (/^\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=/.test(rest)) {
        parts.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
  }

  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractSetCookieHeaders(headers: Headers): string[] {
  const hdr = headers as Headers & {
    getSetCookie?: () => string[];
    raw?: () => Record<string, string[]>;
  };

  if (typeof hdr.getSetCookie === "function") {
    const values = hdr.getSetCookie();
    if (Array.isArray(values) && values.length > 0) return values;
  }

  if (typeof hdr.raw === "function") {
    const raw = hdr.raw();
    const values = raw["set-cookie"] || raw["Set-Cookie"];
    if (Array.isArray(values) && values.length > 0) return values;
  }

  const combined = headers.get("set-cookie");
  if (!combined) return [];
  return splitSetCookieHeader(combined);
}

function applySetCookies(jar: CookieJar, headers: Headers): void {
  for (const line of extractSetCookieHeaders(headers)) {
    const firstPart = line.split(";")[0]?.trim();
    if (!firstPart) continue;
    const idx = firstPart.indexOf("=");
    if (idx <= 0) continue;
    const name = firstPart.slice(0, idx).trim();
    const value = firstPart.slice(idx + 1).trim();
    if (!name) continue;
    if (!value) {
      jar.delete(name);
      continue;
    }
    jar.set(name, value);
  }
}

function buildCookieHeader(jar: CookieJar): string {
  if (jar.size === 0) return "";
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function isRedirectStatus(statusCode: number): boolean {
  return (
    statusCode === 301 ||
    statusCode === 302 ||
    statusCode === 303 ||
    statusCode === 307 ||
    statusCode === 308
  );
}

async function fetchWithCookieJar(input: {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  jar: CookieJar;
  timeoutMs: number;
}): Promise<{ status: number; text: string; finalUrl: string }> {
  let currentUrl = input.url;
  let method = input.method;
  let body = input.body;

  for (let redirects = 0; redirects <= REDIRECT_LIMIT; redirects += 1) {
    const headers = new Headers(input.headers);
    const cookieHeader = buildCookieHeader(input.jar);
    if (cookieHeader) {
      headers.set("Cookie", cookieHeader);
    }

    const response = await fetch(currentUrl, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs),
    });

    applySetCookies(input.jar, response.headers);

    const location = response.headers.get("location");
    if (isRedirectStatus(response.status) && location) {
      if (redirects === REDIRECT_LIMIT) {
        throw new AltametricsIngestionTestError(
          "too many redirects from Altametrics",
          502,
        );
      }
      currentUrl = new URL(location, currentUrl).toString();
      const shouldSwitchToGet =
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) &&
          method === "POST");
      if (shouldSwitchToGet) {
        method = "GET";
        body = undefined;
      }
      continue;
    }

    const text = await response.text();
    return {
      status: response.status,
      text,
      finalUrl: currentUrl,
    };
  }

  throw new AltametricsIngestionTestError(
    "failed to call Altametrics endpoint",
    502,
  );
}

function ensure2xx(label: string, status: number, body: string): void {
  if (status >= 200 && status < 300) return;
  throw new AltametricsIngestionTestError(
    `${label} failed`,
    502,
    `status=${status} body=${body.slice(0, 300)}`,
  );
}

function isLoginHtml(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('data-i="log"') &&
    lower.includes('name="rname"') &&
    lower.includes('name="rpass"')
  );
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseXmlAttributes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    out[match[1]] = decodeXmlEntities(match[2]);
  }
  return out;
}

function parseMoney(value?: string): number {
  const raw = String(value ?? "")
    .replace(/,/g, "")
    .trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function parseTransCount(value?: string): number {
  const raw = String(value ?? "")
    .replace(/,/g, "")
    .trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n));
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function toFixedMoneyString(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0.00";
  return value.toFixed(2);
}

function parseAdhocDataXml(xml: string): {
  totalMeta: Record<string, string>;
  stores: ParsedAltametricsStore[];
} {
  const body = xml.replace(/^\uFEFF/, "");
  const totalMatch = body.match(/<Total\b([^>]*)>/i);
  if (!totalMatch) {
    throw new AltametricsIngestionTestError(
      "Altametrics XML parse failed",
      502,
      "missing <Total> element in response",
    );
  }
  const totalMeta = parseXmlAttributes(totalMatch[1] || "");

  const stores: ParsedAltametricsStore[] = [];
  const storeRe = /<Store\b([^>]*)>([\s\S]*?)<\/Store>/gi;
  let storeMatch: RegExpExecArray | null;
  while ((storeMatch = storeRe.exec(body)) !== null) {
    const storeAttrs = parseXmlAttributes(storeMatch[1] || "");
    const storeKey = String(storeAttrs.Store || storeAttrs.store || "").trim();
    if (!storeKey) continue;

    const inner = storeMatch[2] || "";
    const valuesByCol = new Map<string, string>();
    const colRe = /<Column\b([^>]*)\/?>/gi;
    let colMatch: RegExpExecArray | null;
    while ((colMatch = colRe.exec(inner)) !== null) {
      const attrs = parseXmlAttributes(colMatch[1] || "");
      const id = String(attrs.id || "").trim();
      if (!id) continue;
      valuesByCol.set(id, String(attrs.val ?? "").trim());
    }

    const netSales = parseMoney(valuesByCol.get("2"));
    const grossSales = parseMoney(valuesByCol.get("4"));
    const tax = parseMoney(valuesByCol.get("3"));
    const transCount = parseTransCount(valuesByCol.get("8"));

    const hasAnyMetric = ["2", "3", "4", "8"].some((id) => {
      const raw = valuesByCol.get(id);
      return typeof raw === "string" && raw.trim().length > 0;
    });

    stores.push({
      storeKey,
      storeIdNum: normalizeStoreIdNum(storeKey),
      netSales,
      grossSales,
      tax,
      transCount,
      statusCode: hasAnyMetric ? "200" : "no_data",
    });
  }

  return { totalMeta, stores };
}

function sanitizeStoreIds(input?: number[]): number[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const out = new Set<number>();
  for (const n of input) {
    if (!Number.isFinite(n) || n <= 0) continue;
    out.add(Math.trunc(n));
  }
  if (out.size === 0) return undefined;
  return [...out].sort((a, b) => a - b);
}

export async function runRustyPlumAltametricsDailyFlashReport(input: {
  busiDate: string;
  storeIds?: number[];
  timeoutMs?: number;
}): Promise<PlumSessionPayload> {
  const busiDateIso = normalizeIsoDate(input.busiDate);
  const storeIds = sanitizeStoreIds(input.storeIds);
  const timeoutMs = resolveTimeoutMs(input.timeoutMs);
  const deadlineAtMs = Date.now() + timeoutMs;

  const username = String(process.env.PLUM_ALTAMETRICS_USERNAME ?? "").trim();
  const password = String(process.env.PLUM_ALTAMETRICS_PASSWORD ?? "").trim();
  if (!username || !password) {
    throw new AltametricsIngestionTestError(
      "Altametrics credentials are not configured",
      500,
      "set PLUM_ALTAMETRICS_USERNAME and PLUM_ALTAMETRICS_PASSWORD",
    );
  }

  const baseUrl = normalizeBaseUrl(process.env.PLUM_ALTAMETRICS_BASE_URL);
  const stype = parseIntEnv("PLUM_ALTAMETRICS_STYPE", DEFAULT_QUERY.stype);
  const ident = parseIntEnv("PLUM_ALTAMETRICS_IDENT", DEFAULT_QUERY.ident);
  const hier = parseIntEnv("PLUM_ALTAMETRICS_HIER", DEFAULT_QUERY.hier);
  const vw = parseIntEnv("PLUM_ALTAMETRICS_VW", DEFAULT_QUERY.vw);
  const tint = parseIntEnv("PLUM_ALTAMETRICS_TINT", DEFAULT_QUERY.tint);
  const serial = toAltametricsSerial(busiDateIso);

  const jar: CookieJar = new Map();
  const loginBody = new URLSearchParams({
    sysred: "none",
    altaction: "",
    rname: username,
    rpass: password,
    isubmit: "Sign In",
  }).toString();

  const login = await fetchWithCookieJar({
    url: `${baseUrl}/`,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Origin: baseUrl,
      Referer: `${baseUrl}/`,
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
    },
    body: loginBody,
    jar,
    timeoutMs: remainingTimeoutMs(deadlineAtMs, "Altametrics login"),
  });
  ensure2xx("Altametrics login", login.status, login.text);
  if (isLoginHtml(login.text)) {
    const invalidMessage = login.text.toLowerCase().includes("invalid login")
      ? "invalid username/password"
      : "login page returned after submit";
    throw new AltametricsIngestionTestError(
      "Altametrics login was not accepted",
      502,
      invalidMessage,
    );
  }

  const shared = new URLSearchParams({
    d0: String(serial),
    d1: String(serial),
    stype: String(stype),
    ident: String(ident),
    hier: String(hier),
    vw: String(vw),
    tint: String(tint),
  });

  const adhoc = await fetchWithCookieJar({
    url: `${baseUrl}/interface.aspx?id=adhoc&${shared.toString()}`,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Accept: "text/html, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      Origin: baseUrl,
      Referer: `${baseUrl}/`,
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:149.0) Gecko/20100101 Firefox/149.0",
    },
    body: "<Data/>",
    jar,
    timeoutMs: remainingTimeoutMs(deadlineAtMs, "Altametrics adhoc preflight"),
  });
  ensure2xx("Altametrics adhoc preflight", adhoc.status, adhoc.text);
  if (isLoginHtml(adhoc.text)) {
    throw new AltametricsIngestionTestError(
      "Altametrics session was rejected during adhoc preflight",
      502,
      "endpoint returned login HTML",
    );
  }

  const dataOnlyUrl = `${baseUrl}/interface.aspx?id=AdhocDataOnly&${shared.toString()}`;
  const dataOnly = await fetchWithCookieJar({
    url: dataOnlyUrl,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Accept: "application/xml, text/xml, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      Origin: baseUrl,
      Referer: `${baseUrl}/`,
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:149.0) Gecko/20100101 Firefox/149.0",
    },
    body: "<Data/>",
    jar,
    timeoutMs: remainingTimeoutMs(deadlineAtMs, "Altametrics data request"),
  });
  ensure2xx("Altametrics data request", dataOnly.status, dataOnly.text);
  if (isLoginHtml(dataOnly.text)) {
    throw new AltametricsIngestionTestError(
      "Altametrics session was rejected during data request",
      502,
      "endpoint returned login HTML",
    );
  }

  const parsed = parseAdhocDataXml(dataOnly.text);
  const filteredStores =
    storeIds && storeIds.length > 0
      ? parsed.stores.filter(
          (s) =>
            typeof s.storeIdNum === "number" && storeIds.includes(s.storeIdNum),
        )
      : parsed.stores;

  const stores: PlumStoreNetSales[] = filteredStores.map((row) => ({
    ssPK: String(row.storeIdNum ?? ""),
    store_id: row.storeKey,
    org: "",
    busiDate: busiDateIso,
    status_code: row.statusCode,
    host_used: new URL(baseUrl).host,
    action_used: "AdhocDataOnly",
    url_used: dataOnlyUrl,
    net_sales: toFixedMoneyString(row.netSales),
    gross_sales: toFixedMoneyString(row.grossSales),
    tax: toFixedMoneyString(row.tax),
    trans_count: String(row.transCount),
    source: "altametrics",
    net_sales_source_field: "altametrics_adhoc",
  }));

  return {
    busiDate: busiDateIso,
    stores,
    generatedAt: new Date().toISOString(),
    reportType: "altametrics_daily_flash",
    altametricsResponse: {
      requestUrl: dataOnlyUrl,
      finalUrl: dataOnly.finalUrl,
      httpStatus: dataOnly.status,
      responseBody: dataOnly.text,
      totalMeta: parsed.totalMeta,
      parsedStoreCount: parsed.stores.length,
      filteredStoreCount: filteredStores.length,
    },
  };
}
