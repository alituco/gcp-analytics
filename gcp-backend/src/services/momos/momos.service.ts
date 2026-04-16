import { randomUUID } from "crypto";

type MomosRating = {
  rating: number;
  reviewCount: number;
  momosScoreRawLocation: number | null;
  momosScoreMinLocation: number | null;
  momosScoreMaxLocation: number | null;
  avgRating: number | null;
  oneStarCount: number;
  twoStarCount: number;
  threeStarCount: number;
  surveysCount: number;
  periodStart: string;
  periodEnd: string;
};

type CacheEntry = {
  expiresAt: number;
  periodStart: string;
  periodEnd: string;
  ratings: Map<number, MomosRating>;
};

const BASE_URL = "https://us-api.momos.io";
const REQUEST_TIMEOUT_MS = 30_000;

let cache: CacheEntry | null = null;
let inflight: Promise<CacheEntry> | null = null;

function getEnv(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

function toYMDUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function calcPeriod(): { start: string; end: string } {
  const now = new Date();
  const end = toYMDUtc(now);
  const startDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const lookback = Number(process.env.MOMOS_LOOKBACK_DAYS ?? "30");
  startDate.setUTCDate(startDate.getUTCDate() - lookback + 1);
  const start = toYMDUtc(startDate);
  return { start, end };
}

function cacheTtlMs(): number {
  const ttlSeconds = Number(process.env.MOMOS_CACHE_TTL_SECONDS ?? "86400");
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return 86_400_000;
  return ttlSeconds * 1000;
}

function isCacheValid(entry: CacheEntry | null): entry is CacheEntry {
  return !!entry && Date.now() < entry.expiresAt;
}

function parseStoreId(outletName: string | undefined | null): number | null {
  if (!outletName) return null;
  const match = outletName.trim().match(/^(\d{2,5})\s*-/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function toNumberOrNull(value: unknown): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

function toNumberOrZero(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return parsed;
}

async function apiRequest<T>(
  method: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`${resp.status} ${method} ${url}: ${text.slice(0, 300)}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

function makeHeaders(token: string, sessionId: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    Origin: "https://us-web.momos.io",
    Referer: "https://us-web.momos.io/",
    "x-http-method-override": "GET",
    "x-session-id": sessionId,
    "req-scope": "MH-FE",
    "req-sent-from": "https://us-web.momos.io",
    silentfetch: "true",
    "x-iframe-login": "false",
    "x-iframe-origin": "null",
  };
}

function makeProxyBody(
  token: string,
  sessionId: string,
  queryParams: Record<string, string>,
): Record<string, unknown> {
  return {
    method: "GET",
    headers: {
      common: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      delete: {},
      get: {},
      head: {},
      post: { "Content-Type": "application/x-www-form-urlencoded" },
      put: { "Content-Type": "application/x-www-form-urlencoded" },
      patch: { "Content-Type": "application/x-www-form-urlencoded" },
      silentFetch: true,
      "req-scope": "MH-FE",
      "req-sent-from": "https://us-web.momos.io",
      "x-iframe-login": "false",
      "x-iframe-origin": null,
      "x-session-id": sessionId,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-HTTP-Method-Override": "GET",
    },
    queryParams,
  };
}

async function login(email: string, password: string): Promise<string> {
  const data = await apiRequest<{ accessToken?: string }>(
    "POST",
    `${BASE_URL}/api/v1/auth/login-auth0`,
    { email, password },
    {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://us-web.momos.io",
      Referer: "https://us-web.momos.io/",
      "client-request-id": randomUUID(),
      "request-group-id": randomUUID(),
      "request-location": "/login",
    },
  );
  if (!data.accessToken) {
    throw new Error("Momos login succeeded but response missing accessToken");
  }
  return data.accessToken;
}

async function validateSession(
  token: string,
  sessionId: string,
): Promise<void> {
  await apiRequest(
    "GET",
    `${BASE_URL}/api/v1/auth/me-auth0`,
    undefined,
    makeHeaders(token, sessionId),
  );
}

async function fetchAnalytics(
  token: string,
  sessionId: string,
  start: string,
  end: string,
): Promise<{ locationLeaderboard?: Array<Record<string, unknown>> }> {
  return apiRequest(
    "POST",
    `${BASE_URL}/api/v1/momos/reviews/analytics`,
    makeProxyBody(token, sessionId, {
      startDate: start,
      endDate: end,
      projections: "locationLeaderboard",
    }),
    makeHeaders(token, sessionId),
  );
}

async function refreshCache(): Promise<CacheEntry> {
  const email = getEnv("MOMOS_EMAIL");
  const password = getEnv("MOMOS_PASSWORD");
  if (!email || !password) {
    return {
      expiresAt: Date.now() + cacheTtlMs(),
      periodStart: "",
      periodEnd: "",
      ratings: new Map(),
    };
  }

  const { start, end } = calcPeriod();
  const sessionId = randomUUID();
  const token = await login(email, password);
  await validateSession(token, sessionId);
  const data = await fetchAnalytics(token, sessionId, start, end);
  const ratings = new Map<number, MomosRating>();

  const rows = data.locationLeaderboard ?? [];
  for (const row of rows) {
    const brand = String((row as { brandName?: string }).brandName ?? "");
    if (brand.toLowerCase() !== "rusty taco") continue;

    const outletName = String(
      (row as { outletName?: string }).outletName ?? "",
    );
    const storeId = parseStoreId(outletName);
    if (storeId == null) continue;

    const rating = Number(
      (row as { avgRating?: number | string }).avgRating ?? 0,
    );
    const reviewCount = Number(
      (row as { reviewsCount?: number | string }).reviewsCount ?? 0,
    );
    const momosScoreRawLocation = toNumberOrNull(
      (row as { momosScoreRawLocation?: number | string })
        .momosScoreRawLocation,
    );
    const momosScoreMinLocation = toNumberOrNull(
      (row as { momosScoreMinLocation?: number | string })
        .momosScoreMinLocation,
    );
    const momosScoreMaxLocation = toNumberOrNull(
      (row as { momosScoreMaxLocation?: number | string })
        .momosScoreMaxLocation,
    );
    const avgRating = toNumberOrNull(
      (row as { avgRating?: number | string }).avgRating,
    );
    const oneStarCount = toNumberOrZero(
      (row as { oneStarCount?: number | string }).oneStarCount,
    );
    const twoStarCount = toNumberOrZero(
      (row as { twoStarCount?: number | string }).twoStarCount,
    );
    const threeStarCount = toNumberOrZero(
      (row as { threeStarCount?: number | string }).threeStarCount,
    );
    const surveysCount = toNumberOrZero(
      (row as { reviewsCountSurveys?: number | string }).reviewsCountSurveys,
    );

    ratings.set(storeId, {
      rating: Number.isFinite(rating) ? rating : 0,
      reviewCount: Number.isFinite(reviewCount) ? reviewCount : 0,
      momosScoreRawLocation,
      momosScoreMinLocation,
      momosScoreMaxLocation,
      avgRating,
      oneStarCount,
      twoStarCount,
      threeStarCount,
      surveysCount,
      periodStart: start,
      periodEnd: end,
    });
  }

  return {
    expiresAt: Date.now() + cacheTtlMs(),
    periodStart: start,
    periodEnd: end,
    ratings,
  };
}

export async function getMomosRatingsMap(): Promise<Map<number, MomosRating>> {
  if (isCacheValid(cache)) return cache.ratings;

  if (!inflight) {
    inflight = refreshCache()
      .then((entry) => {
        cache = entry;
        return entry;
      })
      .catch((err) => {
        console.error("[momos] refresh failed:", err);
        return (
          cache ?? {
            expiresAt: Date.now() + cacheTtlMs(),
            periodStart: "",
            periodEnd: "",
            ratings: new Map(),
          }
        );
      })
      .finally(() => {
        inflight = null;
      });
  }

  const entry = await inflight;
  return entry.ratings;
}
