import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { NextApiRequest, NextApiResponse } from "next";

import { privateProxyResponse, proxyAuthHeaders } from "./proxyAuthHeaders";

// Annual exports exceed Next's buffered rewrite limit. Stream only these two endpoints.
export function proxyItradeUpload(action: "preview" | "import") {
  return (req: NextApiRequest, res: NextApiResponse) => {
    privateProxyResponse(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      res.status(405).end();
      return;
    }
    if (Number(req.headers["content-length"]) > 128 * 1024 * 1024) {
      res.status(413).json({ error: "Choose a CSV file of 128 MiB or less." });
      return;
    }
    const url = new URL(
      `/api/admin/itrade/${action}`,
      process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://localhost:4000",
    );
    for (const key of ["filename", "sha256"]) {
      const value = req.query[key];
      if (typeof value === "string") url.searchParams.set(key, value);
    }
    let headers: Record<string, string>;
    try {
      headers = proxyAuthHeaders(req.headers);
    } catch {
      res.status(400).json({ error: "Invalid account context" });
      return;
    }
    for (const key of [
      "referer",
      "content-type",
      "content-length",
      "content-encoding",
    ]) {
      const value = req.headers[key];
      if (typeof value === "string") headers[key] = value;
    }
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise<void>((resolve) => {
      const upload = request(
        url,
        { method: "POST", headers, timeout: 600_000 },
        (response) => {
          res.status(response.statusCode || 502);
          res.setHeader(
            "Content-Type",
            response.headers["content-type"] || "application/json",
          );
          response.on("error", () => res.destroy());
          response.pipe(res);
        },
      );
      upload.on("timeout", () => upload.destroy(new Error("Upload timed out")));
      upload.on("error", () => {
        if (!res.destroyed && !res.headersSent)
          res.status(502).json({ error: "The import service is unavailable." });
      });
      req.on("aborted", () => upload.destroy());
      res.on("close", () => {
        upload.destroy();
        resolve();
      });
      req.pipe(upload);
    });
  };
}
