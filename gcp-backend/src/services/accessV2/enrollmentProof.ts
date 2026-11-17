import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import type { CognitoConfig } from "../auth/cognito/config";

export const ENROLLMENT_PROOF_TTL_SECONDS = 120;
export type NativeEnrollmentPurpose = "native_signup" | "native_link";
export type EnrollmentProofSigner = { keyId: string; privateKey: KeyObject };
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** This key is separate from application sessions and is never sent to Cognito. */
export function enrollmentProofSigner(
  env = process.env,
): EnrollmentProofSigner | null {
  if (env.COGNITO_ENROLLMENT_ENABLED !== "true") return null;
  const keyId = env.COGNITO_ENROLLMENT_SIGNING_KEY_ID;
  const encoded = env.COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64;
  if (!keyId || !/^[A-Za-z0-9_-]{1,32}$/.test(keyId) || !encoded) {
    throw new Error("Missing enrollment signing configuration");
  }
  try {
    const der = Buffer.from(encoded, "base64");
    if (der.toString("base64") !== encoded) throw new Error();
    const privateKey = createPrivateKey({
      key: der,
      format: "der",
      type: "pkcs8",
    });
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error();
    return { keyId, privateKey };
  } catch {
    throw new Error("Invalid enrollment signing configuration");
  }
}

export function signEnrollmentProof(
  signer: EnrollmentProofSigner,
  target: Pick<CognitoConfig, "poolId" | "clientId">,
  enrollment: {
    id: string;
    email: string;
    purpose: NativeEnrollmentPurpose;
    expiresAt: Date;
  },
  now = Date.now(),
): string {
  const iat = Math.floor(now / 1000);
  const exp = Math.min(
    iat + ENROLLMENT_PROOF_TTL_SECONDS,
    Math.floor(enrollment.expiresAt.getTime() / 1000),
  );
  if (
    signer.privateKey.asymmetricKeyType !== "ed25519" ||
    !/^[A-Za-z0-9_-]{1,32}$/.test(signer.keyId) ||
    !UUID.test(enrollment.id) ||
    enrollment.email !== enrollment.email.trim().toLowerCase() ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(enrollment.email) ||
    !["native_signup", "native_link"].includes(enrollment.purpose) ||
    !Number.isSafeInteger(iat) ||
    !Number.isSafeInteger(exp) ||
    exp <= iat
  )
    throw new Error("Invalid enrollment proof input");
  const header = Buffer.from(
    JSON.stringify({
      alg: "EdDSA",
      typ: "access-enrollment+jwt",
      kid: signer.keyId,
    }),
  ).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      v: 1,
      iss: "dashboard360-enrollment",
      aud: "cognito-presignup",
      pool: target.poolId,
      client: target.clientId,
      email: enrollment.email,
      purpose: enrollment.purpose,
      enrollment: enrollment.id,
      iat,
      exp,
    }),
  ).toString("base64url");
  const message = `${header}.${claims}`;
  return `${message}.${sign(null, Buffer.from(message), signer.privateKey).toString("base64url")}`;
}
