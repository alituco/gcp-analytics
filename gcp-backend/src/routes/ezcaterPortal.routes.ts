import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { enabled } from "../services/ezcaterPortal/connection.service";
import {
  dashboard,
  saveSettings,
  enqueueRun,
  resumeRun,
  acknowledgeAlert,
  portalAction,
  cancelDryRun,
} from "../services/ezcaterPortal/jobs.service";
import {
  saveNotificationSettings,
  queueTestEmail,
  createNotification,
  recordConnectionStatus,
} from "../services/ezcaterPortal/notifications.service";
import { pool } from "../config/db";

export const ezcaterPortalRoutes = Router();
ezcaterPortalRoutes.all(
  "/admin/ezcater-portal/:action",
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    if (auth.role !== "admin")
      return res.status(403).json({ error: "Administrators only." });
    if (!enabled())
      return res.status(404).json({
        error: "Connection feature is not enabled in this environment.",
      });
    const action = String(req.params.action);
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
      ]).has(action)
    )
      return res.status(404).json({ error: "Unknown action." });
    if (
      req.method !== (["status", "dashboard"].includes(action) ? "GET" : "POST")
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
    try {
      const actor = auth.user.id,
        body = req.body || {};
      if (action === "dashboard") return res.json(await dashboard(actor));
      if (action === "settings")
        return res.json(await saveSettings(actor, body));
      if (action === "notifications")
        return res.json(await saveNotificationSettings(actor, body));
      if (action === "test-email")
        return res.status(202).json(await queueTestEmail(actor));
      if (action === "cancel-dry-run")
        return res.json(await cancelDryRun(body.runId));
      if (action === "runs")
        return res.status(202).json(
          await enqueueRun(actor, body.startDate, body.endDate, "manual", {
            dryRun: body.dryRun,
            runDate: body.runDate,
            runTime: body.runTime,
            timezone: body.timezone,
          }),
        );
      if (action === "resume")
        return res.status(202).json(await resumeRun(body.runId));
      if (action === "acknowledge")
        return res.json(await acknowledgeAlert(actor, body.alertId));
      const result = await portalAction(actor, action, body);
      if (["start", "verify"].includes(action)) {
        if (result.error)
          await createNotification(
            "connection_failed",
            "An ezCater sign-in attempt failed. Open the operations page to review the connection and retry.",
            null,
            "connection:failure",
          );
        await recordConnectionStatus();
      }
      if (
        action === "verify" &&
        result.status === "connected" &&
        !result.error
      ) {
        await pool.query(
          `UPDATE public.ezcater_portal_runs SET status='queued',error=NULL,finished_at=NULL WHERE status='needs_verification'`,
        );
      }
      return res.json(result);
    } catch (e) {
      // Only controlled application messages. Never return filesystem/DB/remote errors.
      const message = e instanceof Error ? e.message : "";
      if (["start", "verify"].includes(action))
        await createNotification(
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
    }
  },
);
