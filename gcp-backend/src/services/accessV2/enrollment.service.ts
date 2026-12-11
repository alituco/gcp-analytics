import { EnrollmentRepository, type EnrollmentRecord } from "./enrollment.repo";
import {
  enrollmentProofSigner,
  signEnrollmentProof,
  type EnrollmentProofSigner,
} from "./enrollmentProof";
import { HttpCognitoClient, type CognitoClient } from "../auth/cognito/client";
import { getAuthService, type AuthService } from "../auth/cognito/service";
import { getCognitoConfig, type CognitoConfig } from "../auth/cognito/config";
import {
  hashToken,
  isOpaqueSession,
  isRandomToken,
  randomToken,
} from "../auth/cognito/crypto";
import { AuthError } from "../auth/cognito/errors";
import { randomUUID } from "node:crypto";

type Repository = Pick<
  EnrollmentRepository,
  | "inspect"
  | "create"
  | "createNativeLink"
  | "providerCreated"
  | "failProviderCreation"
  | "confirm"
  | "forLogin"
  | "state"
  | "acceptExisting"
>;
type Auth = Pick<
  AuthService,
  "startLogin" | "beginNativeLogin" | "authenticateSession"
>;
function tokenHash(token: string) {
  if (!isRandomToken(token)) throw new AuthError("INVALID_TRANSACTION", 400);
  return hashToken(token);
}
function password(value: string) {
  if (typeof value !== "string" || !value || value.length > 256)
    throw new AuthError("PASSWORD_POLICY", 400);
}
function progress(record: EnrollmentRecord, now: number) {
  const status =
    record.status === "consumed"
      ? ("completed" as const)
      : record.status === "reconciliation_required" ||
          record.expires_at.getTime() <= now ||
          record.attempts >= 5 ||
          (record.provider === "cognito" &&
            record.status === "pending" &&
            now - record.created_at.getTime() > 30_000)
        ? ("manual_reconciliation_required" as const)
        : record.provider === "google"
          ? ("redirect_required" as const)
          : record.status === "verified"
            ? ("password_and_mfa_required" as const)
            : record.status === "provider_created"
              ? ("confirmation_required" as const)
              : ("in_progress" as const);
  return {
    enrollmentId: record.id,
    purpose: record.purpose,
    status,
    expiresAt: record.expires_at,
  };
}

export class EnrollmentService {
  constructor(
    private readonly config: CognitoConfig,
    private readonly signer: EnrollmentProofSigner,
    private readonly repository: Repository = new EnrollmentRepository(),
    private readonly client: CognitoClient = new HttpCognitoClient(config),
    private readonly auth: Auth = getAuthService(),
    private readonly clock: () => number = Date.now,
  ) {}

  async inspect(invitationToken: string, sessionToken = "") {
    const invitation = await this.repository.inspect(
      tokenHash(invitationToken),
    );
    // This is display guidance only. Acceptance still performs its existing
    // locked session, invitation and permission checks independently.
    const session = isOpaqueSession(sessionToken)
      ? await this.auth.authenticateSession(sessionToken)
      : null;
    const email = session?.email.trim().toLowerCase();
    const [local, domain] = invitation.email.split("@");
    return {
      emailHint: `${local.slice(0, 1)}***@${domain}`,
      existingAccount: invitation.existingAccount,
      currentAccount: email
        ? {
            email,
            matchesInvitation: email === invitation.email.trim().toLowerCase(),
          }
        : null,
    };
  }
  private async createProvider(
    record: EnrollmentRecord,
    bindingToken: string,
    value: string,
  ) {
    if (!this.client.signUp || record.purpose === "google_login")
      throw new AuthError("AUTH_UNAVAILABLE", 503);
    try {
      const result = await this.client.signUp({
        email: record.email,
        password: value,
        enrollmentProof: signEnrollmentProof(
          this.signer,
          this.config,
          {
            id: record.id,
            email: record.email,
            purpose: record.purpose,
            expiresAt: record.expires_at,
          },
          this.clock(),
        ),
      });
      await this.repository.providerCreated(
        record.id,
        hashToken(bindingToken),
        result.subject,
      );
      return {
        status: "confirmation_required" as const,
        resumed: false,
        enrollmentId: record.id,
        bindingToken,
        expiresAt: record.expires_at,
        ...(result.deliveryDestination
          ? { deliveryDestination: result.deliveryDestination }
          : {}),
      };
    } catch (error) {
      // A transport/limit/DB failure may follow successful remote creation. Never
      // retry, reset a password or recover by email alone; retain a reservation.
      await this.repository
        .failProviderCreation(
          record.id,
          hashToken(bindingToken),
          error instanceof AuthError && error.code === "PASSWORD_POLICY",
        )
        .catch(() => undefined);
      if (error instanceof AuthError && error.code === "PASSWORD_POLICY")
        throw error;
      throw new AuthError("ENROLLMENT_RECONCILIATION_REQUIRED", 409);
    }
  }
  async start(input: {
    invitationToken: string;
    method: "native" | "google";
    password?: string;
    bindingToken?: string;
  }) {
    if (!["native", "google"].includes(input.method))
      throw new AuthError("INVALID_TRANSACTION", 400);
    if (input.method === "native") {
      password(input.password!);
      if (!this.client.signUp) throw new AuthError("AUTH_UNAVAILABLE", 503);
    }
    const bindingToken = isRandomToken(input.bindingToken ?? "")
      ? input.bindingToken!
      : randomToken();
    const id = randomUUID();
    const record = await this.repository.create({
      id,
      tokenHash: tokenHash(input.invitationToken),
      bindingHash: hashToken(bindingToken),
      issuer: this.config.issuer,
      clientId: this.config.clientId,
      purpose: input.method === "google" ? "google_login" : "native_signup",
    });
    if (input.method === "native") {
      if (record.id !== id)
        return {
          ...progress(record, this.clock()),
          bindingToken,
          resumed: true,
        };
      return this.createProvider(record, bindingToken, input.password!);
    }
    const started = await this.auth.startLogin({
      provider: "google",
      onboardingId: record.id,
      bindingToken,
      returnTo: "/app",
    });
    return {
      status: "redirect" as const,
      resumed: record.id !== id,
      enrollmentId: record.id,
      bindingToken,
      expiresAt: record.expires_at,
      redirectUrl: started.authorizationUrl,
    };
  }
  async nativeLink(input: {
    sessionToken: string;
    password: string;
    bindingToken?: string;
  }) {
    password(input.password);
    if (
      !this.client.signUp ||
      !isOpaqueSession(input.sessionToken) ||
      !(await this.auth.authenticateSession(input.sessionToken))
    )
      throw new AuthError("REAUTH_REQUIRED", 403);
    const bindingToken = isRandomToken(input.bindingToken ?? "")
      ? input.bindingToken!
      : randomToken();
    const id = randomUUID();
    const record = await this.repository.createNativeLink({
      id,
      sessionHash: hashToken(input.sessionToken),
      bindingHash: hashToken(bindingToken),
      issuer: this.config.issuer,
      clientId: this.config.clientId,
    });
    if (record.id !== id)
      return { ...progress(record, this.clock()), bindingToken, resumed: true };
    return this.createProvider(record, bindingToken, input.password);
  }
  async state(input: {
    enrollmentId: string;
    bindingToken: string;
    sessionToken?: string;
  }) {
    const sessionHash =
      isOpaqueSession(input.sessionToken ?? "") &&
      (await this.auth.authenticateSession(input.sessionToken!))
        ? hashToken(input.sessionToken!)
        : undefined;
    const record = await this.repository.state({
      id: input.enrollmentId,
      bindingHash: tokenHash(input.bindingToken),
      issuer: this.config.issuer,
      clientId: this.config.clientId,
      sessionHash,
    });
    return progress(record, this.clock());
  }
  async confirm(input: {
    enrollmentId: string;
    bindingToken: string;
    code: string;
  }) {
    if (!this.client.confirmSignUp || !/^\d{6}$/.test(input.code))
      throw new AuthError("INVALID_CODE", 400);
    await this.repository.confirm(
      input.enrollmentId,
      tokenHash(input.bindingToken),
      (email) => this.client.confirmSignUp!({ email, code: input.code }),
    );
    // Confirmation does not consume the invitation, activate grants or sign in.
    return {
      status: "password_and_mfa_required" as const,
      enrollmentId: input.enrollmentId,
    };
  }
  async beginPassword(input: {
    enrollmentId: string;
    bindingToken: string;
    password: string;
    rememberMe?: boolean;
  }) {
    password(input.password);
    const record = await this.repository.forLogin({
      id: input.enrollmentId,
      bindingHash: tokenHash(input.bindingToken),
      issuer: this.config.issuer,
      clientId: this.config.clientId,
      provider: "cognito",
    });
    return this.auth.beginNativeLogin({
      email: record.email,
      password: input.password,
      bindingToken: input.bindingToken,
      onboardingId: record.id,
      rememberMe: input.rememberMe === true,
      returnTo: "/app",
    });
  }
  async accept(input: {
    invitationToken: string;
    sessionToken: string;
  }): Promise<void> {
    if (
      !isOpaqueSession(input.sessionToken) ||
      !(await this.auth.authenticateSession(input.sessionToken))
    )
      throw new AuthError("REAUTH_REQUIRED", 403);
    await this.repository.acceptExisting({
      tokenHash: tokenHash(input.invitationToken),
      sessionHash: hashToken(input.sessionToken),
      issuer: this.config.issuer,
    });
  }
}
let singleton: EnrollmentService | undefined;
export function getEnrollmentService(): EnrollmentService {
  if (!singleton) {
    const signer = enrollmentProofSigner();
    const config = getCognitoConfig();
    if (!signer || !config) throw new AuthError("AUTH_UNAVAILABLE", 503);
    singleton = new EnrollmentService(config, signer);
  }
  return singleton;
}

/** Presentation only. Native-link acceptance independently rechecks everything. */
export async function canCreateNativePassword(
  userId: number,
  provider: unknown,
): Promise<boolean> {
  if (
    provider !== "google" ||
    process.env.COGNITO_ENROLLMENT_ENABLED !== "true"
  )
    return false;
  try {
    if (!enrollmentProofSigner()) return false;
    const config = getCognitoConfig();
    return config
      ? await new EnrollmentRepository().canCreatePassword(
          userId,
          config.issuer,
        )
      : false;
  } catch {
    return false;
  }
}
