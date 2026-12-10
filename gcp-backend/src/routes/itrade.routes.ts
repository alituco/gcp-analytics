import { Router, type ErrorRequestHandler, type RequestHandler } from "express";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pool } from "../config/db";
import { requireAuth } from "../middleware/requireAuth";
import {
  getInvoiceReviews,
  setInvoiceWarningIgnored,
  approvePurchaseFormat,
  parseFormatAnswer,
  PurchaseReviewError,
} from "../repositories/itradeReviews.repo";
import { getItradeCoverage } from "../repositories/itradeCoverage.repo";
import { isRecipePlatformAdmin } from "../repositories/recipeCatalogAccess.repo";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { ingestPurchaseUpload } from "../services/recipeCatalog/imports/ingestPurchaseUpload";

export const itradeRoutes = Router();
const MAX_BYTES = 128 * 1024 * 1024;
const requireItradeAdmin: RequestHandler = async (req, res, next) => {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  if (
    authz.accessProfile !== "standard" ||
    !(await isRecipePlatformAdmin(authz.user.id))
  ) {
    res.status(403).json({ error: "Platform admin access required." });
    return;
  }
  res.locals.itradeActorId = String(authz.user.id);
  next();
};
itradeRoutes.use(
  (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  },
  requireAuth,
  requireItradeAdmin,
);

itradeRoutes.get("/access", (_req, res) => {
  res.json({ allowed: true });
});

itradeRoutes.get("/coverage", async (_req, res) => {
  res.json(await getItradeCoverage());
});

itradeRoutes.get("/reviews", async (req, res) => {
  const sha = req.query.invoice;
  if (
    sha !== undefined &&
    (typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha))
  ) {
    res.status(400).json({ error: "Invalid invoice file." });
    return;
  }
  res.json(await getInvoiceReviews(sha));
});
itradeRoutes.post("/reviews/visibility", async (req, res) => {
  const { invoice, id, ignored } = req.body ?? {};
  if (
    typeof invoice !== "string" ||
    !/^[a-f0-9]{64}$/.test(invoice) ||
    typeof id !== "string" ||
    !/^[a-f0-9]{32}$/.test(id) ||
    typeof ignored !== "boolean"
  ) {
    res.status(400).json({ error: "Choose a warning on an imported invoice." });
    return;
  }
  try {
    res.json(
      await setInvoiceWarningIgnored(
        invoice,
        id,
        ignored,
        Number(res.locals.itradeActorId),
      ),
    );
  } catch (e) {
    if (!(e instanceof PurchaseReviewError)) throw e;
    res.status(e.status).json({ error: e.message });
  }
});
itradeRoutes.post("/reviews", async (req, res) => {
  try {
    res.json(
      await approvePurchaseFormat(
        parseFormatAnswer(req.body),
        Number(res.locals.itradeActorId),
      ),
    );
  } catch (e) {
    if (e instanceof PurchaseReviewError) {
      res.status(e.status).json({ error: e.message });
      return;
    }
    throw e;
  }
});

function handleUpload(apply: boolean): RequestHandler {
  return async (req, res) => {
    const fileName = req.query.filename;
    if (
      typeof fileName !== "string" ||
      fileName.length > 255 ||
      /[/\\]/.test(fileName) ||
      Array.from(fileName).some((char) => char < " " || char === "\x7f") ||
      !/\.csv$/i.test(fileName)
    ) {
      res
        .status(400)
        .json({ error: "Choose an iTrade Product Analysis CSV file." });
      return;
    }
    const expectedSha256 = req.query.sha256;
    if (
      apply &&
      (typeof expectedSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(expectedSha256))
    ) {
      res.status(400).json({ error: "Preview the file before importing it." });
      return;
    }
    if (
      req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
        "application/octet-stream" ||
      (req.headers["content-encoding"] &&
        req.headers["content-encoding"] !== "identity")
    ) {
      res.status(415).json({ error: "Upload the uncompressed CSV file." });
      return;
    }
    if (Number(req.headers["content-length"]) > MAX_BYTES) {
      res.status(413).json({ error: "Choose a CSV file of 128 MiB or less." });
      return;
    }
    const directory = await mkdtemp(join(tmpdir(), "dashboard360-itrade-"));
    try {
      const filePath = join(directory, "upload.csv");
      const output = await open(filePath, "wx", 0o600);
      let bytes = 0;
      try {
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) {
            req.resume();
            res
              .status(413)
              .json({ error: "Choose a CSV file of 128 MiB or less." });
            return;
          }
          await output.writeFile(chunk);
        }
      } finally {
        await output.close();
      }
      if (!bytes) {
        res.status(400).json({ error: "The uploaded file is empty." });
        return;
      }
      const result = await ingestPurchaseUpload(pool, {
        filePath,
        fileName,
        apply,
        actorId: res.locals.itradeActorId,
        expectedSha256: apply ? String(expectedSha256) : undefined,
      });
      res.json(result);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status && status >= 400 && status < 500 && error instanceof Error) {
        res.status(status).json({ error: error.message });
      } else {
        throw error;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}

itradeRoutes.post("/preview", handleUpload(false));
itradeRoutes.post("/import", handleUpload(true));

const handleImportError: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const coverage = req.path === "/coverage";
  console.error(
    coverage
      ? "[itrade] purchase coverage failed"
      : "[itrade] purchase upload failed",
    error instanceof Error ? error.name : "unknown",
  );
  res.status(500).json({
    error: coverage
      ? "Purchase coverage could not be loaded."
      : "The import could not be completed.",
  });
};
itradeRoutes.use(handleImportError);
