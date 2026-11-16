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

  const url = `${BACKEND_ORIGIN}/api/rusty/plum/daily-traffic-pdf`;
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
      signal: AbortSignal.timeout(600_000),
    });

    const bytes = Buffer.from(await upstream.arrayBuffer());
    const ct =
      upstream.headers.get("content-type") || "application/octet-stream";
    const cd = upstream.headers.get("content-disposition");

    res.status(upstream.status);
    res.setHeader("Content-Type", ct);
    if (cd) res.setHeader("Content-Disposition", cd);
    return res.send(bytes);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    console.error("[frontend/api/rusty/plum/daily-traffic-pdf]", detail);
    return res.status(502).json({ error: "proxy_failed", detail });
  }
}
