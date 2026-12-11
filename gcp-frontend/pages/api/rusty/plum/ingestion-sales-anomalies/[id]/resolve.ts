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
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const anomalyId = String(rawId ?? "").trim();
  if (!/^\d+$/.test(anomalyId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "anomaly id must be a positive integer",
    });
  }

  const brandKey =
    typeof req.query.brandKey === "string" ? req.query.brandKey.trim() : "";
  const query = brandKey ? `?brandKey=${encodeURIComponent(brandKey)}` : "";
  const url = `${BACKEND_ORIGIN}/api/rusty/plum/ingestion-sales-anomalies/${encodeURIComponent(anomalyId)}/resolve${query}`;

  try {
    const upstream = await fetch(url, {
      method: "POST",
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
    console.error(
      "[frontend/api/rusty/plum/ingestion-sales-anomalies/resolve]",
      detail,
    );
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
