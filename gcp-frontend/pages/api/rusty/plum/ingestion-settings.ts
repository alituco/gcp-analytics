import type { NextApiRequest, NextApiResponse } from "next";
import {
  proxyAuthHeaders,
  privateProxyResponse,
} from "@/src/lib/api/proxyAuthHeaders";

const BACKEND_ORIGIN =
  process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://backend:4001";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  privateProxyResponse(res);
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const brandKey =
    typeof req.query.brandKey === "string" ? req.query.brandKey.trim() : "";
  const query = brandKey ? `?brandKey=${encodeURIComponent(brandKey)}` : "";
  const url = `${BACKEND_ORIGIN}/api/rusty/plum/ingestion-settings${query}`;
  const contentType =
    typeof req.headers["content-type"] === "string"
      ? req.headers["content-type"]
      : "application/json";

  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers: {
        ...proxyAuthHeaders(req.headers),
        ...(req.method === "PUT" ? { "Content-Type": contentType } : {}),
      },
      body:
        req.method === "PUT"
          ? typeof req.body === "string"
            ? req.body
            : JSON.stringify(req.body ?? {})
          : undefined,
      signal: AbortSignal.timeout(60_000),
    });

    const text = await upstream.text();
    const upstreamContentType =
      upstream.headers.get("content-type") || "application/json; charset=utf-8";
    res.status(upstream.status);
    res.setHeader("Content-Type", upstreamContentType);
    return res.send(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    console.error("[frontend/api/rusty/plum/ingestion-settings]", detail);
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
