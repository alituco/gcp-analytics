import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import type { CognitoConfig } from "../auth/cognito/config";
import type { CognitoClient } from "../auth/cognito/client";
import type {
  AuthService,
  AuthenticatedSession,
} from "../auth/cognito/service";
import { hashToken, randomToken } from "../auth/cognito/crypto";
import { AuthError } from "../auth/cognito/errors";
import { enrollmentProofSigner, signEnrollmentProof } from "./enrollmentProof";
import { EnrollmentService } from "./enrollment.service";
import type { EnrollmentRepository, EnrollmentRecord } from "./enrollment.repo";

const key = generateKeyPairSync("ed25519");
const config: CognitoConfig = {
  mode: "hybrid",
  region: "us-west-2",
  poolId: "us-west-2_test",
  clientId: "testclient",
  clientSecret: "synthetic-client-secret",
  issuer: "https://cognito-idp.us-west-2.amazonaws.com/us-west-2_test",
  domain: "https://test.example.invalid",
  callbackUrl: "http://localhost:3040/api/auth/cognito/callback",
  logoutUrl: "http://localhost:3040/",
  publicOrigin: "http://localhost:3040",
  encryptionKey: randomBytes(32),
  encryptionKeyVersion: "v1",
};
function harness() {
  const invitationToken = randomToken();
  const calls: string[] = [];
  const record: EnrollmentRecord = {
    id: randomUUID(),
    invitation_id: randomUUID(),
    browser_binding_hash: "",
    issuer: config.issuer,
    client_id: config.clientId,
    email: "new@example.invalid",
    purpose: "native_signup",
    provider: "cognito",
    provider_subject: null,
    status: "pending",
    bound_user_id: null,
    bound_session_id: null,
    expires_at: new Date(Date.now() + 600_000),
    verified_at: null,
    attempts: 0,
    created_at: new Date(),
  };
  let assertion = "";
  let failedCertainlyUncreated: boolean | undefined;
  const repo: Pick<
    EnrollmentRepository,
    | "inspect"
    | "create"
    | "createNativeLink"
    | "providerCreated"
    | "failProviderCreation"
    | "confirm"
    | "forLogin"
    | "acceptExisting"
    | "state"
  > = {
    inspect: async (hash) => {
      assert.equal(hash, hashToken(invitationToken));
      calls.push("inspect");
      return { email: record.email, existingAccount: false };
    },
    create: async (input) => {
      calls.push("create");
      assert.equal(input.tokenHash, hashToken(invitationToken));
      assert.notEqual(input.bindingHash, invitationToken);
      Object.assign(record, {
        id: input.id,
        browser_binding_hash: input.bindingHash,
        purpose: input.purpose,
        provider: input.purpose === "google_login" ? "google" : "cognito",
      });
      return record;
    },
    createNativeLink: async (input) => {
      calls.push("createNativeLink");
      Object.assign(record, {
        id: input.id,
        purpose: "native_link",
        invitation_id: null,
        browser_binding_hash: input.bindingHash,
      });
      return record;
    },
    providerCreated: async (id, hash, subject) => {
      calls.push("providerCreated");
      assert.equal(id, record.id);
      assert.equal(hash, record.browser_binding_hash);
      record.provider_subject = subject;
      record.status = "provider_created";
    },
    failProviderCreation: async (_id, _hash, certain) => {
      calls.push("failProviderCreation");
      failedCertainlyUncreated = certain;
    },
    confirm: async (id, hash, operation) => {
      calls.push("confirm");
      assert.equal(id, record.id);
      assert.equal(hash, record.browser_binding_hash);
      await operation(record.email);
      record.status = "verified";
    },
    forLogin: async (input) => {
      calls.push("forLogin");
      assert.equal(input.bindingHash, record.browser_binding_hash);
      return record;
    },
    state: async (input) => {
      calls.push("state");
      assert.equal(input.id, record.id);
      assert.equal(input.bindingHash, record.browser_binding_hash);
      assert.equal(input.issuer, config.issuer);
      assert.equal(input.clientId, config.clientId);
      return record;
    },
    acceptExisting: async (input) => {
      calls.push("acceptExisting");
      assert.equal(input.tokenHash, hashToken(invitationToken));
    },
  };
  const client: CognitoClient = {
    exchange: async () => {
      throw new Error("not used");
    },
    refresh: async () => {
      throw new Error("not used");
    },
    revoke: async () => {},
    signUp: async (input) => {
      calls.push("signUp");
      assertion = input.enrollmentProof;
      assert.equal(input.email, record.email);
      return { subject: randomUUID() };
    },
    confirmSignUp: async (input) => {
      calls.push("confirmSignUp");
      assert.equal(input.email, record.email);
      assert.equal(input.code, "123456");
    },
  };
  const auth: Pick<
    AuthService,
    "startLogin" | "beginNativeLogin" | "authenticateSession"
  > = {
    startLogin: async (input) => {
      calls.push("startLogin");
      assert.equal(input?.onboardingId, record.id);
      assert.equal(
        hashToken(input!.bindingToken!),
        record.browser_binding_hash,
      );
      return {
        state: randomToken(),
        bindingToken: input!.bindingToken!,
        authorizationUrl: `${config.domain}/oauth2/authorize`,
      };
    },
    beginNativeLogin: async (input) => {
      calls.push("beginNativeLogin");
      assert.equal(input.email, record.email);
      assert.equal(input.onboardingId, record.id);
      return {
        type: "challenge",
        challenge: "EMAIL_OTP",
        transactionId: randomToken(),
        bindingToken: input.bindingToken!,
        expiresAt: new Date(Date.now() + 60_000),
      };
    },
    authenticateSession: async () => null,
  };
  const service = new EnrollmentService(
    config,
    { keyId: "v1", privateKey: key.privateKey },
    repo,
    client,
    auth,
  );
  return {
    service,
    repo,
    client,
    auth,
    invitationToken,
    calls,
    record,
    assertion: () => assertion,
    failure: () => failedCertainlyUncreated,
  };
}

test("server proof interoperates with Lambda verifier and exposes no invitation, password, role or session authority", () => {
  const now = Date.now();
  const id = randomUUID();
  const assertion = signEnrollmentProof(
    { keyId: "v1", privateKey: key.privateKey },
    config,
    {
      id,
      email: "new@example.invalid",
      purpose: "native_signup",
      expiresAt: new Date(now + 600_000),
    },
    now,
  );
  const admission = createRequire(__filename)(
    "../../../../infra/cognito-user-migration/src/admission.mjs",
  ) as {
    verifyEnrollmentProof(
      value: string,
      target: object,
      env: object,
      email: string,
      now: number,
    ): Record<string, unknown>;
  };
  const claims = admission.verifyEnrollmentProof(
    assertion,
    config,
    {
      ENROLLMENT_PROOF_PUBLIC_KEYS_JSON: JSON.stringify({
        v1: key.publicKey
          .export({ format: "der", type: "spki" })
          .toString("base64"),
      }),
    },
    "new@example.invalid",
    now,
  );
  assert.equal(claims.enrollment, id);
  assert.equal(Number(claims.exp) - Number(claims.iat), 120);
  assert.deepEqual(Object.keys(claims).sort(), [
    "aud",
    "client",
    "email",
    "enrollment",
    "exp",
    "iat",
    "iss",
    "pool",
    "purpose",
    "v",
  ]);
});

test("enrollment signing remains disabled by default and refuses other key algorithms", () => {
  assert.equal(enrollmentProofSigner({}), null);
  const encoded = key.privateKey
    .export({ format: "der", type: "pkcs8" })
    .toString("base64");
  assert.equal(
    enrollmentProofSigner({
      COGNITO_ENROLLMENT_ENABLED: "true",
      COGNITO_ENROLLMENT_SIGNING_KEY_ID: "v1",
      COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64: encoded,
    })?.privateKey.asymmetricKeyType,
    "ed25519",
  );
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.throws(
    () =>
      enrollmentProofSigner({
        COGNITO_ENROLLMENT_ENABLED: "true",
        COGNITO_ENROLLMENT_SIGNING_KEY_ID: "v1",
        COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64: rsa.privateKey
          .export({ format: "der", type: "pkcs8" })
          .toString("base64"),
      }),
    /Invalid enrollment/,
  );
});

test("native signup and confirmation never create a session; password plus EMAIL_OTP is a separate required step", async () => {
  const h = harness();
  const started = await h.service.start({
    invitationToken: h.invitationToken,
    method: "native",
    password: "Synthetic-pass1!",
  });
  assert.equal(started.status, "confirmation_required");
  assert.equal(started.resumed, false);
  assert.deepEqual(h.calls, ["create", "signUp", "providerCreated"]);
  assert.ok(!h.assertion().includes(h.invitationToken));
  const confirmed = await h.service.confirm({
    enrollmentId: started.enrollmentId,
    bindingToken: started.bindingToken,
    code: "123456",
  });
  assert.equal(confirmed.status, "password_and_mfa_required");
  assert.ok(!h.calls.includes("beginNativeLogin"));
  const login = await h.service.beginPassword({
    enrollmentId: started.enrollmentId,
    bindingToken: started.bindingToken,
    password: "Synthetic-pass1!",
  });
  assert.equal(login.challenge, "EMAIL_OTP");
  assert.equal(login.type, "challenge");
});

test("Google signup uses browser-bound OAuth and never invokes password registration", async () => {
  const h = harness();
  const result = await h.service.start({
    invitationToken: h.invitationToken,
    method: "google",
  });
  assert.equal(result.status, "redirect");
  assert.deepEqual(h.calls, ["create", "startLogin"]);
});

test("ambiguous creation and known password rejection have distinct recovery reservations", async () => {
  for (const code of [
    "AUTH_UNAVAILABLE",
    "IDENTITY_CONFLICT",
    "RATE_LIMITED",
    "PASSWORD_POLICY",
  ] as const) {
    const h = harness();
    h.client.signUp = async () => {
      throw new AuthError(code, code === "PASSWORD_POLICY" ? 400 : 503);
    };
    await assert.rejects(
      () =>
        h.service.start({
          invitationToken: h.invitationToken,
          method: "native",
          password: "Synthetic-pass1!",
        }),
      {
        code:
          code === "PASSWORD_POLICY"
            ? code
            : "ENROLLMENT_RECONCILIATION_REQUIRED",
      },
    );
    assert.equal(h.failure(), code === "PASSWORD_POLICY");
    assert.ok(!h.calls.includes("providerCreated"));
  }
});

test("invalid invite/password/browser input and unauthenticated linking cannot reach provider or acceptance", async () => {
  const h = harness();
  await assert.rejects(
    () =>
      h.service.start({
        invitationToken: "not-a-token",
        method: "native",
        password: "synthetic",
      }),
    { code: "INVALID_TRANSACTION" },
  );
  await assert.rejects(
    () =>
      h.service.start({
        invitationToken: h.invitationToken,
        method: "native",
        password: "",
      }),
    { code: "PASSWORD_POLICY" },
  );
  await assert.rejects(
    () =>
      h.service.confirm({
        enrollmentId: h.record.id,
        bindingToken: "bad",
        code: "123456",
      }),
    { code: "INVALID_TRANSACTION" },
  );
  await assert.rejects(
    () =>
      h.service.nativeLink({
        sessionToken: `s1.${randomToken()}`,
        password: "synthetic",
      }),
    { code: "REAUTH_REQUIRED" },
  );
  await assert.rejects(
    () =>
      h.service.accept({
        sessionToken: `s1.${randomToken()}`,
        invitationToken: h.invitationToken,
      }),
    { code: "REAUTH_REQUIRED" },
  );
  assert.deepEqual(h.calls, []);
});

test("same-browser retry resumes the reservation without creating or changing the provider password", async () => {
  const h = harness();
  const started = await h.service.start({
    invitationToken: h.invitationToken,
    method: "native",
    password: "Synthetic-pass1!",
  });
  h.repo.create = async (input) => {
    assert.equal(input.bindingHash, hashToken(started.bindingToken));
    assert.notEqual(input.id, h.record.id);
    return h.record;
  };
  const resumed = await h.service.start({
    invitationToken: h.invitationToken,
    method: "native",
    password: "Never-use-this-again1!",
    bindingToken: started.bindingToken,
  });
  assert.equal(resumed.enrollmentId, started.enrollmentId);
  assert.equal(resumed.status, "confirmation_required");
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.bindingToken, started.bindingToken);
  assert.equal(h.calls.filter((call) => call === "signUp").length, 1);
  h.record.status = "verified";
  assert.equal(
    (
      await h.service.start({
        invitationToken: h.invitationToken,
        method: "native",
        password: "Never-use-this-again1!",
        bindingToken: started.bindingToken,
      })
    ).status,
    "password_and_mfa_required",
  );
  assert.equal(h.calls.filter((call) => call === "signUp").length, 1);
});

test("state is bound to browser/pool/client and returns only safe progress; stale pending requires manual reconciliation", async () => {
  const h = harness();
  const bindingToken = randomToken();
  h.record.browser_binding_hash = hashToken(bindingToken);
  const state = () =>
    h.service.state({ enrollmentId: h.record.id, bindingToken });
  assert.deepEqual(await state(), {
    enrollmentId: h.record.id,
    purpose: "native_signup",
    status: "in_progress",
    expiresAt: h.record.expires_at,
  });
  h.record.created_at = new Date(Date.now() - 40_000);
  assert.equal((await state()).status, "manual_reconciliation_required");
  h.record.status = "provider_created";
  assert.equal((await state()).status, "confirmation_required");
  h.record.status = "verified";
  assert.equal((await state()).status, "password_and_mfa_required");
  h.record.expires_at = new Date(0);
  assert.equal((await state()).status, "manual_reconciliation_required");
  assert.ok(h.calls.every((call) => call === "state"));
  await assert.rejects(
    () => h.service.state({ enrollmentId: h.record.id, bindingToken: "bad" }),
    { code: "INVALID_TRANSACTION" },
  );
});

function inspectedSession(email: string): AuthenticatedSession {
  return {
    userId: 7,
    email,
    provider: "cognito",
    sessionId: randomUUID(),
    googleLinked: false,
    nativeAuthenticatedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    rememberMe: false,
  };
}

test("invitation inspection treats missing, malformed and expired session cookies as signed out", async () => {
  const h = harness();
  const expired = `s1.${randomToken()}`;
  h.auth.authenticateSession = async (token) => {
    assert.equal(token, expired);
    h.calls.push("authenticateSession");
    return null;
  };
  for (const token of [undefined, "not-a-session", expired]) {
    assert.deepEqual(await h.service.inspect(h.invitationToken, token), {
      emailHint: "n***@example.invalid",
      existingAccount: false,
      currentAccount: null,
    });
  }
  assert.deepEqual(h.calls, [
    "inspect",
    "inspect",
    "inspect",
    "authenticateSession",
  ]);
});

test("invitation inspection compares validated account email exactly after normalization and never accepts the invitation", async () => {
  const h = harness();
  const session = `s1.${randomToken()}`;
  h.record.email = "New@Example.Invalid";
  h.auth.authenticateSession = async (token) => {
    assert.equal(token, session);
    h.calls.push("authenticateSession");
    return inspectedSession(" NEW@EXAMPLE.INVALID ");
  };
  assert.deepEqual(await h.service.inspect(h.invitationToken, session), {
    emailHint: "N***@Example.Invalid",
    existingAccount: false,
    currentAccount: { email: "new@example.invalid", matchesInvitation: true },
  });
  assert.deepEqual(h.calls, ["inspect", "authenticateSession"]);
});

test("matching masked hints and email aliases do not imply invitation ownership", async () => {
  const h = harness();
  for (const email of ["nancy@example.invalid", "new+alias@example.invalid"]) {
    h.auth.authenticateSession = async () => inspectedSession(email);
    const result = await h.service.inspect(
      h.invitationToken,
      `s1.${randomToken()}`,
    );
    assert.deepEqual(result, {
      emailHint: "n***@example.invalid",
      existingAccount: false,
      currentAccount: { email, matchesInvitation: false },
    });
    assert.equal(JSON.stringify(result).includes(h.record.email), false);
  }
  assert.deepEqual(h.calls, ["inspect", "inspect"]);
});

test("invitation inspection does not turn authentication or repository failures into a match", async () => {
  const h = harness();
  const outage = new AuthError("AUTH_UNAVAILABLE", 503);
  h.auth.authenticateSession = async () => {
    throw outage;
  };
  await assert.rejects(
    h.service.inspect(h.invitationToken, `s1.${randomToken()}`),
    (error) => error === outage,
  );
  h.repo.inspect = async () => {
    throw outage;
  };
  h.auth.authenticateSession = async () => {
    assert.fail("Invalid invitation must stop before session inspection");
  };
  await assert.rejects(
    h.service.inspect(h.invitationToken, `s1.${randomToken()}`),
    (error) => error === outage,
  );
  assert.deepEqual(h.calls, ["inspect"]);
});
