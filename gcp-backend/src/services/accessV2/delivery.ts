import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { pool } from "../../config/db";
import { env } from "../../config/env";
import { legacyCredentialsAllowed } from "../auth/authHttp";
import { getCognitoConfig, getAuthMode } from "../auth/cognito/config";
import { hashToken, isOpaqueSession } from "../auth/cognito/crypto";
import type { AuthenticatedSession } from "../auth/cognito/service";
import type { RequestAuthContext } from "../auth/authorization.service";
import { AccessHttpError, buildV2RequestAuthContext } from "./http";
import { AccessRepository } from "./repository";
import { getAccessExecution, type AccessExecution } from "./runtime";

type DeliveryRequest = Request & {
  cookies?: Record<string, string | undefined>;
  auth?: { userId: number };
  authSession?: AuthenticatedSession;
  authz?: RequestAuthContext;
};

function fingerprint(execution: AccessExecution): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        userId: execution.loaded.snapshot.account.userId,
        accountRevision: execution.loaded.snapshot.account.revision,
        contextKey: execution.context?.contextKey,
        // Account revisions contain every resolved child's key/revision. A
        // removed contributor invalidates delivery even if another grant overlaps.
        contextRevision: execution.context?.revision,
        operation: execution.operation,
        scopes: Object.keys(execution.scopes)
          .sort()
          .map((brand) => [brand, execution.scopes[brand]!.fingerprint]),
      }),
    )
    .digest("hex");
}

function requestBinding(req: Request) {
  return {
    method: req.method,
    baseUrl: req.baseUrl,
    path: req.path,
    query: structuredClone(req.query),
    params: structuredClone(req.params),
    body: structuredClone(req.body),
    headers: { "x-access-context": req.headers["x-access-context"] },
  };
}

/** Capture before generating a buffered artifact. Invoke the returned guard
 * after generation, before any content headers/bytes. It deliberately bypasses
 * the request's cached authz and never changes the scope used to build the file.
 * Local session status and authorization are read in one fresh DB snapshot;
 * no provider refresh, session mutation, or legacy fallback happens here. */
export function createAccessDeliveryGuard(req: Request) {
  const request = req as DeliveryRequest;
  const original = getAccessExecution();
  const fencedWithoutScope =
    !original &&
    (request.authz?.accessV2 ||
      request.authz?.user.authorization_version === 2);
  if (!original && !fencedWithoutScope) return async () => true;
  const binding = requestBinding(req);
  const bindingJson = JSON.stringify(binding);
  const token = request.cookies?.[env.COOKIE_NAME];
  const sessionId = request.authSession?.sessionId;
  const provider = request.authSession?.provider;
  const userId = original?.loaded.snapshot.account.userId;
  const originalFingerprint = original && fingerprint(original);

  return async (
    res: Response,
    validateArtifact?: () => Promise<boolean>,
  ): Promise<boolean> => {
    // Calling this after streaming started is a programming error. Stop the
    // response rather than attempting to append an authorization error to it.
    if (res.headersSent) {
      res.destroy();
      return false;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.vary("Cookie");
    res.vary("X-Access-Context");
    const fail = (status: 403 | 503) => {
      res.status(status).json(
        status === 403
          ? {
              error:
                "Access changed while this report was prepared. Please reload and try again.",
              code: "ACCESS_CHANGED",
            }
          : {
              error:
                "Access verification is temporarily unavailable. Please try again.",
              code: "TEMPORARILY_UNAVAILABLE",
            },
      );
      return false;
    };
    try {
      if (!original || !userId) return fail(503);
      if (
        !token ||
        request.auth?.userId !== userId ||
        request.cookies?.[env.COOKIE_NAME] !== token ||
        request.authSession?.sessionId !== sessionId ||
        JSON.stringify(requestBinding(req)) !== bindingJson
      )
        return fail(403);
      if (validateArtifact && !(await validateArtifact())) return fail(403);
      const client = await pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const loaded = await new AccessRepository(pool).loadWithClient(
          client,
          userId,
        );
        if (!loaded || !loaded.user.is_active)
          throw new AccessHttpError("ACCESS_CHANGED");
        if (isOpaqueSession(token)) {
          const config = getCognitoConfig();
          if (!config || !sessionId || loaded.user.auth_policy !== "cognito")
            throw new AccessHttpError("ACCESS_CHANGED");
          const active = await client.query(
            `SELECT 1 FROM public.auth_sessions s
             JOIN public.user_auth_identities i ON i.id=s.identity_id AND i.user_id=s.user_id
             WHERE s.id=$1 AND s.user_id=$2 AND s.token_hash=$3
               AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
               AND i.issuer=$4 AND i.provider=$5`,
            [sessionId, userId, hashToken(token), config.issuer, provider],
          );
          if (active.rowCount !== 1)
            throw new AccessHttpError("ACCESS_CHANGED");
        } else {
          if (sessionId || getAuthMode() === "cognito")
            throw new AccessHttpError("ACCESS_CHANGED");
          let claims: jwt.JwtPayload;
          try {
            const decoded = jwt.verify(token, env.JWT_SECRET, {
              algorithms: ["HS256"],
            });
            if (typeof decoded === "string")
              throw new Error("Invalid identity");
            claims = decoded;
          } catch {
            throw new AccessHttpError("ACCESS_CHANGED");
          }
          if (
            Number(claims.sub) !== userId ||
            !legacyCredentialsAllowed(loaded.user, claims.iat ?? Number.NaN)
          )
            throw new AccessHttpError("ACCESS_CHANGED");
        }
        const fresh = buildV2RequestAuthContext(loaded, binding).accessV2;
        if (!fresh || fingerprint(fresh) !== originalFingerprint)
          throw new AccessHttpError("ACCESS_CHANGED");
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    } catch (error) {
      return fail(error instanceof AccessHttpError ? error.status : 503);
    }
  };
}
