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

  const url = `${BACKEND_ORIGIN}/api/rusty/plum/daily-sales-report`;
  const contentType =
    typeof req.headers["content-type"] === "string"
      ? req.headers["content-type"]
      : "application/json";

  const body =
    typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});

  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": contentType,
        ...proxyAuthHeaders(req.headers),
      },
      body,
      // Session refresh + multi-store scrape can run long.
      signal: AbortSignal.timeout(600_000),
    });

    const text = await upstream.text();
    const upstreamContentType =
      upstream.headers.get("content-type") || "application/json; charset=utf-8";

    res.status(upstream.status);
    res.setHeader("Content-Type", upstreamContentType);
    return res.send(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    console.error("[frontend/api/rusty/plum/daily-sales-report]", detail);
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
