import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { enabled } from "../services/ezcaterPortal/auth/portalConnection.service";
import {
  dashboard,
  saveSettings,
  enqueueRun,
  resumeRun,
  acknowledgeAlert,
  portalAction,
  cancelDryRun,
  paymentDetail,
} from "../services/ezcaterPortal/jobs/portalOperations.service";
import {
  saveNotificationSettings,
  queueTestEmail,
  createNotification,
  recordConnectionStatus,
} from "../services/ezcaterPortal/jobs/notifications.service";
import { pool } from "../config/db";
import { beginWorkerWake } from "../services/ezcaterPortal/jobs/workerWake.service";
import {
  getPortalAccount,
  listPortalAccounts,
} from "../services/ezcaterPortal/config/accounts";

export const ezcaterPortalRoutes = Router();
ezcaterPortalRoutes.all(
  [
    "/admin/ezcater-portal/:accountKey/:action",
    "/admin/ezcater-portal/:action",
  ],
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    if (auth.role !== "admin")
      return res.status(403).json({ error: "Administrators only." });
    if (process.env.EZCATER_PORTAL_READ_ONLY === "true" && req.method !== "GET")
      return res.status(403).json({
        error: "Read-only preview: changes and scraping are disabled.",
      });
    if (!enabled())
      return res.status(404).json({
        error: "Connection feature is not enabled in this environment.",
      });
    const action = String(req.params.action);
    // The old endpoint always means Rusty; it never follows a selected account.
    const accountKey =
      req.params.accountKey === undefined
        ? "rusty_taco"
        : String(req.params.accountKey);
    if (action === "accounts" && req.params.accountKey === undefined) {
      if (req.method !== "GET")
        return res.status(405).json({ error: "Method not allowed." });
      return res.json({
        accounts: listPortalAccounts().map(({ key, label, brandKey }) => ({
          key,
          label,
          brandKey,
        })),
      });
    }
    try {
      getPortalAccount(accountKey);
    } catch {
      return res.status(404).json({ error: "Unknown ezCater account." });
    }
    if (
      !new Set([
        "status",
        "start",
        "verify",
        "disconnect",
        "dashboard",
        "settings",
        "runs",
        "resume",
        "acknowledge",
        "notifications",
        "test-email",
        "cancel-dry-run",
        "payment",
      ]).has(action)
    )
      return res.status(404).json({ error: "Unknown action." });
    if (
      req.method !==
      (["status", "dashboard", "payment"].includes(action) ? "GET" : "POST")
    )
      return res.status(405).json({ error: "Method not allowed." });
    if (req.method === "POST") {
      const origins = (process.env.CORS_ORIGIN || "http://localhost:3000")
        .split(",")
        .map((s) => s.trim());
      if (
        !req.headers.origin ||
        !origins.includes(req.headers.origin) ||
        !req.is("application/json") ||
        req.get("X-Ezcater-Connection") !== "1"
      ) {
        return res.status(403).json({ error: "Request origin rejected." });
      }
    }
    let releaseWake: (() => Promise<void>) | undefined;
    try {
      if (req.method === "POST")
        releaseWake = await beginWorkerWake(accountKey);
      const actor = auth.user.id,
        body = req.body || {};
      if (action === "dashboard")
        return res.json(await dashboard(accountKey, actor));
      if (action === "payment") {
        const detail = await paymentDetail(
          accountKey,
          String(req.query.paymentId || ""),
        );
        return detail
          ? res.json(detail)
          : res.status(404).json({ error: "Payment not found." });
      }
      if (action === "settings")
        return res.json(await saveSettings(accountKey, actor, body));
      if (action === "notifications")
        return res.json(
          await saveNotificationSettings(accountKey, actor, body),
        );
      if (action === "test-email")
        return res.status(202).json(await queueTestEmail(accountKey, actor));
      if (action === "cancel-dry-run")
        return res.json(await cancelDryRun(accountKey, body.runId));
      if (action === "runs")
        return res.status(202).json(
          await enqueueRun(
            accountKey,
            actor,
            body.startDate,
            body.endDate,
            "manual",
            {
              dryRun: body.dryRun,
              runDate: body.runDate,
              runTime: body.runTime,
              timezone: body.timezone,
            },
          ),
        );
      if (action === "resume")
        return res.status(202).json(await resumeRun(accountKey, body.runId));
      if (action === "acknowledge")
        return res.json(
          await acknowledgeAlert(accountKey, actor, body.alertId),
        );
      const result = await portalAction(accountKey, actor, action, body);
      if (["start", "verify"].includes(action)) {
        if (result.error)
          await createNotification(
            accountKey,
            "connection_failed",
            "An ezCater sign-in attempt failed. Open the operations page to review the connection and retry.",
            null,
            "connection:failure",
          );
        await recordConnectionStatus(accountKey);
      }
      if (
        ["verify", "start"].includes(action) &&
        result.status === "connected" &&
        !result.error
      ) {
        const waiting = await pool.query(
          `SELECT id FROM public.ezcater_portal_runs WHERE account_key=$1 AND status='needs_verification'`,
          [accountKey],
        );
        for (const run of waiting.rows) await resumeRun(accountKey, run.id);
      }
      return res.json(result);
    } catch (e) {
      // Only controlled application messages. Never return filesystem/DB/remote errors.
      const message = e instanceof Error ? e.message : "";
      if (releaseWake && ["start", "verify"].includes(action))
        await createNotification(
          accountKey,
          "connection_failed",
          "The ezCater sign-in request could not complete. Open the operations page to review the connection.",
          null,
          "connection:failure",
        ).catch(() => {});
      const safe =
        /^(Please wait|Save email|Enter the|Choose a|A connection|Portal request stopped|Email not ready)/.test(
          message,
        );
      return res.status(400).json({
        error: safe
          ? message
          : "Connection request failed. Check the local configuration.",
      });
    } finally {
      await releaseWake?.().catch(() => {
        // The durable request survives and destroying the connection releases
        // its barrier, including when the API fails after saving the action.
        console.warn("ezCater wake barrier disconnected; work remains queued.");
      });
    }
  },
);
