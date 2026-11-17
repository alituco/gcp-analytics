import type { NextApiRequest, NextApiResponse } from "next";
import {
  proxyAuthHeaders,
  privateProxyResponse,
} from "@/src/lib/api/proxyAuthHeaders";

const BACKEND_ORIGIN =
  process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://backend:4001";
const DEFAULT_PROXY_TIMEOUT_MS = 180_000;

export const config = {
  api: {
    responseLimit: false,
  },
  maxDuration: 180,
};

function proxyTimeoutMs(): number {
  const parsed = Number.parseInt(
    process.env.FRANCHISEE_INVOICE_ADMIN_PROXY_TIMEOUT_MS ?? "",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_PROXY_TIMEOUT_MS;
}

function buildPath(req: NextApiRequest): string {
  const rawPath = req.query.path;
  const pathParts = Array.isArray(rawPath)
    ? rawPath
    : typeof rawPath === "string"
      ? [rawPath]
      : [];
  const suffix = pathParts.map(encodeURIComponent).join("/");

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(req.query)) {
    if (key === "path") continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else if (typeof value === "string") {
      params.set(key, value);
    }
  }

  const query = params.toString();
  return `/api/rusty/franchisee-invoices/admin${
    suffix ? `/${suffix}` : ""
  }${query ? `?${query}` : ""}`;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  privateProxyResponse(res);
  if (req.method !== "GET" && req.method !== "PUT" && req.method !== "POST") {
    res.setHeader("Allow", "GET, PUT, POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const url = `${BACKEND_ORIGIN}${buildPath(req)}`;
  const contentType =
    typeof req.headers["content-type"] === "string"
      ? req.headers["content-type"]
      : "application/json";

  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers: {
        ...proxyAuthHeaders(req.headers),
        ...(req.method === "PUT" || req.method === "POST"
          ? { "Content-Type": contentType }
          : {}),
      },
      body:
        req.method === "PUT" || req.method === "POST"
          ? typeof req.body === "string"
            ? req.body
            : JSON.stringify(req.body ?? {})
          : undefined,
      signal: AbortSignal.timeout(proxyTimeoutMs()),
    });

    const text = await upstream.text();
    const upstreamContentType =
      upstream.headers.get("content-type") || "application/json; charset=utf-8";
    res.status(upstream.status);
    res.setHeader("Content-Type", upstreamContentType);
    return res.send(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    console.error("[frontend/api/rusty/franchisee-invoices/admin]", detail);
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
