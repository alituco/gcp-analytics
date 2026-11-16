import { Router, type Request, type Response } from "express";
import { env } from "../config/env";
import { AuthError } from "../services/auth/cognito/errors";
import {
  getEnrollmentService,
  type EnrollmentService,
} from "../services/accessV2/enrollment.service";
import { AccessManagementError } from "../services/accessV2/managementInput";
import {
  authCookieOptions,
  createAuthRateLimit,
  privateAuthResponse,
  requireAuthOrigin,
  setNativeBindingCookie,
  setOAuthBindingCookie,
} from "../services/auth/authHttp";

type Service = Pick<
  EnrollmentService,
  | "inspect"
  | "start"
  | "confirm"
  | "beginPassword"
  | "nativeLink"
  | "accept"
  | "state"
>;
const cookieName = () => `${env.COOKIE_NAME}_enrollment`;
function body(
  req: Request,
  allowed: readonly string[],
): Record<string, unknown> {
  if (
    !req.body ||
    typeof req.body !== "object" ||
    Array.isArray(req.body) ||
    Object.keys(req.body).some((key) => !allowed.includes(key))
  )
    throw new AuthError("INVALID_TRANSACTION", 400);
  return req.body as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 4096)
    throw new AuthError("INVALID_TRANSACTION", 400);
  return value;
}
function errorResponse(res: Response, error: unknown) {
  if (error instanceof AuthError)
    return res.status(error.status).json({ code: error.code });
  if (error instanceof AccessManagementError && error.status === 403)
    return res.status(403).json({ code: "ACCOUNT_NOT_APPROVED" });
  // Management/SQL/provider errors may contain sensitive context. They are not
  // logged or serialized here, including error.message/cause/stack.
  return res.status(503).json({ code: "AUTH_UNAVAILABLE" });
}
function response(
  res: Response,
  result: Awaited<ReturnType<Service["start"]>>,
) {
  res.cookie(cookieName(), result.bindingToken, {
    ...authCookieOptions(),
    expires: result.expiresAt,
  });
  if (result.status === "redirect")
    setOAuthBindingCookie(res, result.bindingToken);
  return res.json({
    status: result.status,
    enrollmentId: result.enrollmentId,
    expiresAt: result.expiresAt,
    resumed: result.resumed,
    ...(result.status === "redirect"
      ? { redirectUrl: result.redirectUrl }
      : "deliveryDestination" in result && result.deliveryDestination
        ? { deliveryDestination: result.deliveryDestination }
        : {}),
  });
}

/** Mount before the authenticated /access router. All writes are origin-checked,
 * rate-limited and browser-bound; authenticated acceptance is checked by service. */
export function createEnrollmentRoutes(
  service: () => Service = getEnrollmentService,
): Router {
  const router = Router();
  const register = (
    path: string,
    operation: (req: Request, res: Response) => Promise<unknown>,
  ) =>
    router.post(
      path,
      privateAuthResponse,
      requireAuthOrigin,
      createAuthRateLimit(10, 15 * 60_000),
      async (req, res) => {
        res.setHeader("Referrer-Policy", "no-referrer");
        try {
          await operation(req, res);
        } catch (error) {
          errorResponse(res, error);
        }
      },
    );
  register("/access/invitations/inspect", async (req, res) => {
    const input = body(req, ["invitationToken"]);
    return res.json(
      await service().inspect(
        text(input.invitationToken),
        req.cookies?.[env.COOKIE_NAME] ?? "",
      ),
    );
  });
  register("/access/enrollment/start", async (req, res) => {
    const input = body(req, ["invitationToken", "method", "password"]);
    if (input.method !== "native" && input.method !== "google")
      throw new AuthError("INVALID_TRANSACTION", 400);
    return response(
      res,
      await service().start({
        invitationToken: text(input.invitationToken),
        method: input.method,
        bindingToken: req.cookies?.[cookieName()] ?? "",
        ...(input.method === "native"
          ? { password: text(input.password) }
          : {}),
      }),
    );
  });
  register("/access/enrollment/state", async (req, res) => {
    const input = body(req, ["enrollmentId"]);
    return res.json(
      await service().state({
        enrollmentId: text(input.enrollmentId),
        bindingToken: req.cookies?.[cookieName()] ?? "",
        sessionToken: req.cookies?.[env.COOKIE_NAME] ?? "",
      }),
    );
  });
  register("/access/enrollment/confirm", async (req, res) => {
    const input = body(req, ["enrollmentId", "code"]);
    return res.json(
      await service().confirm({
        enrollmentId: text(input.enrollmentId),
        code: text(input.code),
        bindingToken: req.cookies?.[cookieName()] ?? "",
      }),
    );
  });
  register("/access/enrollment/password", async (req, res) => {
    const input = body(req, ["enrollmentId", "password", "rememberMe"]);
    if (input.rememberMe !== undefined && typeof input.rememberMe !== "boolean")
      throw new AuthError("INVALID_TRANSACTION", 400);
    const result = await service().beginPassword({
      enrollmentId: text(input.enrollmentId),
      password: text(input.password),
      bindingToken: req.cookies?.[cookieName()] ?? "",
      rememberMe: input.rememberMe === true,
    });
    setNativeBindingCookie(res, result.bindingToken, result.expiresAt);
    return res.json({
      status: "challenge",
      transactionId: result.transactionId,
      challenge: result.challenge,
      expiresAt: result.expiresAt,
      ...(result.deliveryDestination
        ? { deliveryDestination: result.deliveryDestination }
        : {}),
    });
  });
  register("/access/enrollment/native-link", async (req, res) => {
    const input = body(req, ["password"]);
    return response(
      res,
      await service().nativeLink({
        password: text(input.password),
        sessionToken: req.cookies?.[env.COOKIE_NAME] ?? "",
        bindingToken: req.cookies?.[cookieName()] ?? "",
      }),
    );
  });
  register("/access/invitations/accept", async (req, res) => {
    const input = body(req, ["invitationToken"]);
    await service().accept({
      invitationToken: text(input.invitationToken),
      sessionToken: req.cookies?.[env.COOKIE_NAME] ?? "",
    });
    return res.json({ status: "accepted" });
  });
  return router;
}
export const enrollmentRoutes = createEnrollmentRoutes();
