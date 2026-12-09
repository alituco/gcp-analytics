import { randomUUID } from "node:crypto";
import {
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";

import {
  privateProxyResponse,
  proxyAuthHeaders,
} from "../../../lib/api/proxyAuthHeaders";

const exportResponseHeaders = [
  "content-type",
  "content-disposition",
  "content-length",
  "content-encoding",
  "x-export-row-count",
  "x-export-generated-at",
  "x-export-warnings",
  "x-data-available-through",
] as const;

function sendError(
  res: ServerResponse,
  status: number,
  error: string,
  detail: string,
) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ error, detail }));
}

export function createDunnItemSalesExportProxy(
  backendOrigin: string,
  timeoutMs = 235_000,
) {
  const url = new URL("/api/dunn/item-sales/export", backendOrigin);
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;

  return async function exportProxy(req: IncomingMessage, res: ServerResponse) {
    const requestId = randomUUID();
    privateProxyResponse(res);
    res.setHeader("X-Request-Id", requestId);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return sendError(
        res,
        405,
        "method_not_allowed",
        "Use POST to export item sales.",
      );
    }

    let headers: OutgoingHttpHeaders;
    try {
      headers = proxyAuthHeaders(req.headers);
    } catch {
      return sendError(
        res,
        400,
        "invalid_account_context",
        "Invalid account context.",
      );
    }
    headers["X-Request-Id"] = requestId;
    for (const key of [
      "content-type",
      "content-length",
      "content-encoding",
      "referer",
    ] as const) {
      if (req.headers[key] !== undefined) headers[key] = req.headers[key];
    }

    const upstreamUrl = new URL(url);
    const query = new URLSearchParams(req.url?.split("?", 2)[1]);
    for (const scope of query.getAll("groupCodeSystem")) {
      upstreamUrl.searchParams.append("groupCodeSystem", scope);
    }
    await new Promise<void>((resolve) => {
      const upstream = request(
        upstreamUrl,
        { method: "POST", headers },
        (response) => {
          if (res.destroyed || res.writableEnded) {
            response.destroy();
            return;
          }
          const forwarded: Record<string, string | string[]> = {};
          for (const key of exportResponseHeaders) {
            if (response.headers[key] !== undefined)
              forwarded[key] = response.headers[key];
          }
          res.writeHead(response.statusCode ?? 502, forwarded);
          response.on("error", () => res.destroy());
          response.pipe(res);
        },
      );

      // A total deadline also bounds an upstream that periodically sends bytes.
      const deadline = setTimeout(() => {
        console.warn("[dunn/item-sales] export proxy deadline", {
          requestId,
          timeoutMs,
        });
        sendError(
          res,
          504,
          "export_proxy_timeout",
          "The item sales export exceeded its response deadline.",
        );
        upstream.destroy();
      }, timeoutMs);
      upstream.on("error", () =>
        sendError(
          res,
          502,
          "export_service_unavailable",
          "The item sales export service is unavailable.",
        ),
      );
      req.once("aborted", () => res.destroy());
      res.once("close", () => {
        clearTimeout(deadline);
        req.unpipe(upstream);
        upstream.destroy();
        resolve();
      });
      req.pipe(upstream);
    });
  };
}
