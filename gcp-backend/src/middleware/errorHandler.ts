import type { NextFunction, Request, Response } from "express";

/** JSON parsing runs before the auth router. Never pass credential-bearing
 * parser errors, request bodies, or provider errors to the generic logger.
 */
export function authErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!/^\/api\/(?:auth|access)(?:\/|$)/i.test(req.path)) {
    next(err);
    return;
  }

  const type =
    err !== null && typeof err === "object" && "type" in err
      ? err.type
      : undefined;
  const tooLarge = type === "entity.too.large";
  const invalidRequest = [
    "entity.parse.failed",
    "request.aborted",
    "request.size.invalid",
    "charset.unsupported",
    "encoding.unsupported",
  ].includes(typeof type === "string" ? type : "");
  const status = tooLarge ? 413 : invalidRequest ? 400 : 503;
  const code = tooLarge
    ? "AUTH_REQUEST_TOO_LARGE"
    : invalidRequest
      ? "INVALID_AUTH_REQUEST"
      : "AUTH_REQUEST_FAILED";

  if (status === 503) console.error("AUTH_REQUEST_FAILED");

  if (res.headersSent) {
    // Express must close a response that has already started. Its default
    // handler may log the error, so forward only this fixed, sanitized error.
    next(Object.assign(new Error(code), { status }));
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.status(status).json({
    error:
      status === 413
        ? "Sign-in request is too large."
        : status === 400
          ? "Invalid sign-in request."
          : "Sign-in is temporarily unavailable. Please try again.",
    code,
  });
}

export function errorHandler(err: unknown, _req: Request, res: Response) {
  console.error(err);
  res.status(500).json({ error: "Internal Server Error" });
}
