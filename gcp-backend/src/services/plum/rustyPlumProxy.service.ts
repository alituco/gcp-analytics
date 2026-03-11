export type PlumSessionPayload = {
  cookies: Record<string, string>;
  headers: Record<string, string>;
  generatedAt: string;
  rawCookiesText?: string;
};

export class PlumProxyError extends Error {
  statusCode: number;
  detail?: string;

  constructor(message: string, statusCode = 502, detail?: string) {
    super(message);
    this.name = "PlumProxyError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

function ensureObjectRecord(
  value: unknown,
  fieldName: "cookies" | "headers",
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PlumProxyError(`invalid ${fieldName} payload from plum service`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function buildServiceUrl(): string {
  // Fixed host-service URL for this simplified debug flow.
  const base = "http://172.17.0.1:8787";
  return `${base}/rusty_plum_daily_sales_report`;
}

export async function runRustyPlumDailySalesReport(): Promise<PlumSessionPayload> {
  const url = buildServiceUrl();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: "{}",
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    throw new PlumProxyError("failed to reach plum host service", 502, detail);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new PlumProxyError(
      "plum host service request failed",
      502,
      `status=${response.status} body=${text || response.statusText}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new PlumProxyError("plum host service returned invalid JSON");
  }

  const body = payload as Record<string, unknown>;
  return {
    cookies: ensureObjectRecord(body.cookies, "cookies"),
    headers: ensureObjectRecord(body.headers, "headers"),
    generatedAt:
      typeof body.generatedAt === "string"
        ? body.generatedAt
        : new Date().toISOString(),
    rawCookiesText:
      typeof body.rawCookiesText === "string" ? body.rawCookiesText : undefined,
  };
}
