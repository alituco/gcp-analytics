import { readFileSync } from "node:fs";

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

function decodeGatewayHex(gatewayHex: string): string | null {
  if (!/^[0-9A-Fa-f]{8}$/.test(gatewayHex)) return null;
  const parts = gatewayHex.match(/../g);
  if (!parts || parts.length !== 4) return null;
  const octets = parts
    .reverse()
    .map((p) => parseInt(p, 16))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
  if (octets.length !== 4) return null;
  return octets.join(".");
}

function readDefaultGateway(): string | null {
  try {
    const raw = readFileSync("/proc/net/route", "utf8");
    const lines = raw.trim().split("\n");
    for (const line of lines.slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 3) continue;
      const destination = cols[1];
      const gateway = cols[2];
      if (destination === "00000000") {
        return decodeGatewayHex(gateway);
      }
    }
  } catch {
    return null;
  }
  return null;
}

function buildServiceUrls(): string[] {
  const bases: string[] = [];
  const addBase = (base: string) => {
    if (!bases.includes(base)) bases.push(base);
  };
  // Linux Docker host gateway for this container network.
  const gw = readDefaultGateway();
  if (gw) addBase(`http://${gw}:8787`);
  // Docker Desktop and some Linux setups.
  addBase("http://host.docker.internal:8787");
  // Common host gateway in default Docker bridge.
  addBase("http://172.17.0.1:8787");
  return bases.map((base) => `${base}/rusty_plum_daily_sales_report`);
}

function parsePayload(payload: unknown): PlumSessionPayload {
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

export async function runRustyPlumDailySalesReport(): Promise<PlumSessionPayload> {
  const urls = buildServiceUrls();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Keep primary timeout below common upstream proxy timeouts (~60s) to avoid socket resets.
  const primaryTimeoutMs = 55_000;
  // Fallback hosts should fail fast.
  const fallbackTimeoutMs = 8_000;

  const networkErrors: string[] = [];
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    const timeoutMs = i === 0 ? primaryTimeoutMs : fallbackTimeoutMs;

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body: "{}",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      networkErrors.push(`${url}: ${detail}`);
      continue;
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new PlumProxyError(
        "plum host service request failed",
        502,
        `url=${url} status=${response.status} body=${text || response.statusText}`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new PlumProxyError("plum host service returned invalid JSON");
    }
    return parsePayload(payload);
  }

  throw new PlumProxyError(
    "failed to reach plum host service",
    502,
    networkErrors.join(" | ") || "no reachable host-service endpoint",
  );
}
