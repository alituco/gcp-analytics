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
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const limit =
    typeof req.query.limit === "string" ? req.query.limit.trim() : "";
  const triggerType =
    typeof req.query.triggerType === "string"
      ? req.query.triggerType.trim()
      : "";
  const brandKey =
    typeof req.query.brandKey === "string" ? req.query.brandKey.trim() : "";
  const params = new URLSearchParams();
  if (limit) params.set("limit", limit);
  if (triggerType) params.set("triggerType", triggerType);
  if (brandKey) params.set("brandKey", brandKey);
  const query = params.toString() ? `?${params.toString()}` : "";
  const url = `${BACKEND_ORIGIN}/api/rusty/plum/ingestion-runs${query}`;

  try {
    const upstream = await fetch(url, {
      method: "GET",
      headers: {
        ...proxyAuthHeaders(req.headers),
      },
      signal: AbortSignal.timeout(30_000),
    });

    const text = await upstream.text();
    const upstreamContentType =
      upstream.headers.get("content-type") || "application/json; charset=utf-8";
    res.status(upstream.status);
    res.setHeader("Content-Type", upstreamContentType);
    return res.send(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    console.error("[frontend/api/rusty/plum/ingestion-runs]", detail);
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
