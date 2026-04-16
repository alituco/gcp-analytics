import type { Request, Response } from "express";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";
import {
  CopilotValidationError,
  getRustyAiCopilotSession,
  listRustyAiCopilotSessions,
  queryRustyAiCopilot,
  updateRustyAiCopilotSession,
  type CopilotFilters,
} from "../services/rusty/rustyCopilot.service";

const RUSTY_BRAND_KEY = "rusty_taco";

function parsePositiveInt(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseStoreIds(value: unknown): number[] | null {
  if (value === null || value === undefined || value === "") return [];
  if (!Array.isArray(value)) return null;
  const out = new Set<number>();
  for (const entry of value) {
    const n = Number.parseInt(String(entry ?? "").trim(), 10);
    if (!Number.isFinite(n) || n <= 0) return null;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function parseQueryStoreIds(value: unknown): number[] | null {
  if (value === null || value === undefined || value === "") return [];
  const source = Array.isArray(value) ? value.join(",") : String(value);
  const parts = source
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const out = new Set<number>();
  for (const p of parts) {
    const n = Number.parseInt(p, 10);
    if (!Number.isFinite(n) || n <= 0) return null;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function parseFilters(value: unknown): CopilotFilters {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CopilotValidationError("filters object is required");
  }
  const raw = value as Record<string, unknown>;
  const modeRaw = String(raw.mode ?? "")
    .trim()
    .toLowerCase();
  if (modeRaw !== "fiscal" && modeRaw !== "custom") {
    throw new CopilotValidationError(
      "filters.mode must be one of: fiscal, custom",
    );
  }

  const storeIds = parseStoreIds(raw.storeIds);
  if (!storeIds || storeIds.length < 1) {
    throw new CopilotValidationError("filters.storeIds must include stores");
  }

  return {
    storeIds,
    mode: modeRaw,
    fiscalPeriod:
      raw.fiscalPeriod === undefined || raw.fiscalPeriod === null
        ? undefined
        : (String(raw.fiscalPeriod).trim().toUpperCase() as
            | "PTD"
            | "QTD"
            | "YTD"),
    asOf:
      raw.asOf === undefined || raw.asOf === null
        ? undefined
        : String(raw.asOf).trim(),
    startDate:
      raw.startDate === undefined || raw.startDate === null
        ? undefined
        : String(raw.startDate).trim(),
    endDate:
      raw.endDate === undefined || raw.endDate === null
        ? undefined
        : String(raw.endDate).trim(),
  };
}

export async function postRustyCopilotQuery(req: Request, res: Response) {
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;

    const cap = requireCapability(authz, "analytics.read");
    if (!cap.ok) {
      return res
        .status(cap.status)
        .json({ error: cap.error, detail: cap.detail });
    }

    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    const question = String(body.question ?? "").trim();
    if (!question) {
      return res.status(400).json({
        error: "bad_request",
        detail: "question is required",
      });
    }

    const filters = parseFilters(body.filters);
    const scoped = resolveScopedStoreIdNums(
      authz,
      RUSTY_BRAND_KEY,
      filters.storeIds,
    );
    if (!scoped.ok) {
      return res.status(scoped.status).json({
        error: scoped.error,
        detail: scoped.detail,
      });
    }

    const sessionId = parsePositiveInt(body.sessionId);
    if (body.sessionId !== undefined && body.sessionId !== null && !sessionId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "sessionId must be a positive integer",
      });
    }

    const forceAgentic =
      body.forceAgentic === undefined || body.forceAgentic === null
        ? undefined
        : Boolean(body.forceAgentic);

    const result = await queryRustyAiCopilot({
      userId: authz.user.id,
      brandKey: RUSTY_BRAND_KEY,
      question,
      filters: { ...filters, storeIds: scoped.storeIds },
      sessionId: sessionId ?? undefined,
      forceAgentic,
    });

    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof CopilotValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: error.message });
    }
    console.error("[rusty/copilot/query]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getRustyCopilotSessions(req: Request, res: Response) {
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;

    const cap = requireCapability(authz, "analytics.read");
    if (!cap.ok) {
      return res
        .status(cap.status)
        .json({ error: cap.error, detail: cap.detail });
    }

    if (!authz.hasBrandAccess(RUSTY_BRAND_KEY)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${RUSTY_BRAND_KEY}`,
      });
    }

    const limit = parsePositiveInt(req.query.limit) ?? 30;
    const result = await listRustyAiCopilotSessions({
      userId: authz.user.id,
      brandKey: RUSTY_BRAND_KEY,
      limit: Math.min(limit, 200),
    });
    return res.status(200).json({ sessions: result });
  } catch (error) {
    if (error instanceof CopilotValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: error.message });
    }
    console.error("[rusty/copilot/sessions]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getRustyCopilotSessionById(req: Request, res: Response) {
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;

    const cap = requireCapability(authz, "analytics.read");
    if (!cap.ok) {
      return res
        .status(cap.status)
        .json({ error: cap.error, detail: cap.detail });
    }
    if (!authz.hasBrandAccess(RUSTY_BRAND_KEY)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${RUSTY_BRAND_KEY}`,
      });
    }

    const sessionId = parsePositiveInt(req.params.sessionId);
    if (!sessionId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "sessionId must be a positive integer",
      });
    }

    const session = await getRustyAiCopilotSession({
      userId: authz.user.id,
      brandKey: RUSTY_BRAND_KEY,
      sessionId,
    });
    if (!session) {
      return res.status(404).json({ error: "not_found" });
    }
    return res.status(200).json(session);
  } catch (error) {
    if (error instanceof CopilotValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: error.message });
    }
    console.error("[rusty/copilot/session]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function patchRustyCopilotSession(req: Request, res: Response) {
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;

    const cap = requireCapability(authz, "analytics.read");
    if (!cap.ok) {
      return res
        .status(cap.status)
        .json({ error: cap.error, detail: cap.detail });
    }
    if (!authz.hasBrandAccess(RUSTY_BRAND_KEY)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${RUSTY_BRAND_KEY}`,
      });
    }

    const sessionId = parsePositiveInt(req.params.sessionId);
    if (!sessionId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "sessionId must be a positive integer",
      });
    }

    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    const title =
      body.title === undefined || body.title === null
        ? undefined
        : String(body.title).trim();
    const isShared =
      body.isShared === undefined || body.isShared === null
        ? undefined
        : Boolean(body.isShared);

    const updated = await updateRustyAiCopilotSession({
      userId: authz.user.id,
      brandKey: RUSTY_BRAND_KEY,
      sessionId,
      title,
      isShared,
    });

    if (!updated) {
      return res.status(404).json({ error: "not_found" });
    }

    return res.status(200).json(updated);
  } catch (error) {
    if (error instanceof CopilotValidationError) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: error.message });
    }
    console.error("[rusty/copilot/session:patch]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getRustyCopilotScopedStores(req: Request, res: Response) {
  try {
    const authz = await requireRequestAuthContext(req, res);
    if (!authz) return;

    const cap = requireCapability(authz, "analytics.read");
    if (!cap.ok) {
      return res
        .status(cap.status)
        .json({ error: cap.error, detail: cap.detail });
    }

    const requestedStoreIds = parseQueryStoreIds(req.query.storeIds);
    if (!requestedStoreIds) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "storeIds query parameter must be a CSV list of positive integers",
      });
    }

    const scoped = resolveScopedStoreIdNums(
      authz,
      RUSTY_BRAND_KEY,
      requestedStoreIds,
    );
    if (!scoped.ok) {
      return res.status(scoped.status).json({
        error: scoped.error,
        detail: scoped.detail,
      });
    }

    return res.status(200).json({
      brand: RUSTY_BRAND_KEY,
      storeIds: scoped.storeIds,
    });
  } catch (error) {
    console.error("[rusty/copilot/scoped-stores]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}
