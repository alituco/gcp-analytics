import { createPublicKey, verify } from "node:crypto";
import {
  configuration,
  databaseConfiguration,
  normalizedEmail,
} from "./migration.mjs";

export const ADMISSION_ERROR = "Registration not approved";
export const NATIVE_ADMISSION_QUERY = `SELECT enrollment_id,email,purpose,status,expires_at,eligible
FROM public.access_signup_admissions WHERE enrollment_id=$1::uuid AND issuer=$2 AND client_id=$3 AND email=$4 LIMIT 2`;
export const MIGRATION_ADMISSION_QUERY = `SELECT email, true AS eligible
FROM public.cognito_migration_credentials WHERE issuer=$1 AND email=$2 AND migration_id=$3::uuid LIMIT 2`;
// The handler validates the exact configured pool/region/client before this
// email-only registered-account projection is reachable. Invitation admission
// retains its issuer binding; this query cannot admit unknown local accounts.
export const GOOGLE_ADMISSION_QUERY = `SELECT email,bool_or(eligible) AS eligible FROM (
  SELECT email,eligible FROM public.access_google_admissions WHERE issuer=$1 AND email=$2
  UNION ALL
  SELECT email,eligible FROM public.access_registered_google_admissions WHERE email=$2
) allowed GROUP BY email LIMIT 2`;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Cognito-generated usernames have UUID formatting without guaranteed RFC variant bits.
const COGNITO_USERNAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const failure = () => new Error(ADMISSION_ERROR);

function segment(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw failure();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw failure();
  return bytes;
}

export function verifyEnrollmentProof(
  value,
  config,
  env,
  email,
  now = Date.now(),
) {
  try {
    if (typeof value !== "string" || value.length > 4096) throw failure();
    const parts = value.split(".");
    if (parts.length !== 3) throw failure();
    const header = JSON.parse(segment(parts[0]).toString("utf8"));
    const claims = JSON.parse(segment(parts[1]).toString("utf8"));
    if (
      !header ||
      Array.isArray(header) ||
      header.alg !== "EdDSA" ||
      header.typ !== "access-enrollment+jwt" ||
      typeof header.kid !== "string" ||
      !/^[A-Za-z0-9_-]{1,32}$/.test(header.kid) ||
      Object.keys(header).sort().join(",") !== "alg,kid,typ"
    )
      throw failure();
    const keys = JSON.parse(env.ENROLLMENT_PROOF_PUBLIC_KEYS_JSON ?? "{}");
    if (
      !keys ||
      Array.isArray(keys) ||
      !Object.hasOwn(keys, header.kid) ||
      typeof keys[header.kid] !== "string"
    )
      throw failure();
    const encoded = keys[header.kid];
    const der = Buffer.from(encoded, "base64");
    if (der.toString("base64") !== encoded) throw failure();
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (
      key.asymmetricKeyType !== "ed25519" ||
      !verify(
        null,
        Buffer.from(`${parts[0]}.${parts[1]}`),
        key,
        segment(parts[2]),
      )
    )
      throw failure();
    const seconds = Math.floor(now / 1000);
    if (
      !claims ||
      Array.isArray(claims) ||
      claims.v !== 1 ||
      claims.iss !== "dashboard360-enrollment" ||
      claims.aud !== "cognito-presignup" ||
      claims.pool !== config.poolId ||
      claims.client !== config.clientId ||
      claims.email !== email ||
      !["native_signup", "native_link"].includes(claims.purpose) ||
      typeof claims.enrollment !== "string" ||
      !UUID.test(claims.enrollment) ||
      !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp) ||
      claims.iat > seconds + 5 ||
      claims.exp <= seconds ||
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > 120 ||
      Object.keys(claims).sort().join(",") !==
        "aud,client,email,enrollment,exp,iat,iss,pool,purpose,v"
    )
      throw failure();
    return claims;
  } catch {
    throw failure();
  }
}

/** No event, error cause, credential or assertion is ever logged. */
export function createAdmissionHandler({
  env,
  getSecret,
  createPool,
  configure = configuration,
  clock = Date.now,
  budgetMs = 4000,
}) {
  return async (event, context = {}) => {
    context.callbackWaitsForEmptyEventLoop = false;
    const abort = new AbortController();
    let pool;
    let client;
    let timer;
    let closing;
    const release = () => {
      const acquired = client;
      client = undefined;
      try {
        acquired?.release(abort.signal.aborted);
      } catch {
        /* redacted */
      }
    };
    const close = () => {
      if (pool && !closing) closing = Promise.resolve().then(() => pool.end());
      return closing ?? Promise.resolve();
    };
    const active = () => {
      if (abort.signal.aborted) throw failure();
    };
    try {
      const config = configure(env, context);
      const migrationCreate =
        event?.triggerSource === "PreSignUp_AdminCreateUser";
      if (
        !event ||
        event.userPoolId !== config.poolId ||
        event.region !== config.region ||
        event.callerContext?.clientId !==
          (migrationCreate ? "CLIENT_ID_NOT_APPLICABLE" : config.clientId)
      )
        throw failure();
      const attributes = event.request?.userAttributes;
      const email = normalizedEmail(attributes?.email);
      let proof;
      let query;
      if (migrationCreate) {
        // Cognito creates the native profile after the migration trigger checks
        // the password. Its service callback carries the immutable migration ID.
        const migrationId = attributes["custom:legacy_migration_id"];
        if (
          typeof event.userName !== "string" ||
          !COGNITO_USERNAME.test(event.userName) ||
          Object.keys(attributes).length !== 3 ||
          attributes.email !== email ||
          attributes.email_verified !== "false" ||
          typeof migrationId !== "string" ||
          !UUID.test(migrationId) ||
          migrationId.toLowerCase() === event.userName.toLowerCase() ||
          event.request.clientMetadata !== undefined ||
          event.request.validationData !== null
        )
          throw failure();
        query = {
          text: MIGRATION_ADMISSION_QUERY,
          values: [config.issuer, email, migrationId],
        };
      } else if (event.triggerSource === "PreSignUp_SignUp") {
        if (
          Object.keys(attributes).some(
            (key) =>
              ![
                "email",
                "email_verified",
                "sub",
                "cognito:user_status",
              ].includes(key),
          ) ||
          (attributes.email_verified !== undefined &&
            attributes.email_verified !== "false")
        )
          throw failure();
        proof = verifyEnrollmentProof(
          event.request?.clientMetadata?.enrollment_proof,
          config,
          env,
          email,
          clock(),
        );
        query = {
          text: NATIVE_ADMISSION_QUERY,
          values: [proof.enrollment, config.issuer, config.clientId, email],
        };
      } else if (event.triggerSource === "PreSignUp_ExternalProvider") {
        if (
          typeof event.userName !== "string" ||
          !/^Google_[^\s]+$/i.test(event.userName) ||
          attributes.email_verified !== "true" ||
          attributes["custom:legacy_migration_id"] !== undefined
        )
          throw failure();
        query = {
          text: GOOGLE_ADMISSION_QUERY,
          values: [config.issuer, email],
        };
      } else throw failure();
      const remaining = Math.min(
        4000,
        budgetMs,
        typeof context.getRemainingTimeInMillis === "function"
          ? context.getRemainingTimeInMillis() - 250
          : budgetMs,
      );
      if (!Number.isFinite(remaining) || remaining <= 0) throw failure();
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          release();
          reject(failure());
        }, remaining);
      });
      const check = async () => {
        const secret =
          config.credentialStore === "lambda-environment"
            ? JSON.stringify({ DATABASE_URL: config.databaseUrl })
            : await getSecret(config, abort.signal);
        active();
        pool = createPool(databaseConfiguration(secret, config));
        pool.on("error", () => {});
        client = await pool.connect();
        let result;
        try {
          active();
          result = await client.query(query);
        } finally {
          release();
        }
        await close();
        active();
        if (!Array.isArray(result?.rows) || result.rows.length !== 1)
          throw failure();
        const row = result.rows[0];
        if (row?.eligible !== true || row.email !== email) throw failure();
        if (
          proof &&
          (row.enrollment_id !== proof.enrollment ||
            row.purpose !== proof.purpose ||
            row.status !== "pending" ||
            !Number.isFinite(new Date(row.expires_at).getTime()) ||
            new Date(row.expires_at).getTime() <= clock() ||
            proof.exp * 1000 > new Date(row.expires_at).getTime())
        )
          throw failure();
        return {
          ...event,
          response: {
            autoConfirmUser: false,
            autoVerifyEmail: false,
            autoVerifyPhone: false,
          },
        };
      };
      return await Promise.race([check(), deadline]);
    } catch {
      throw failure();
    } finally {
      clearTimeout(timer);
      abort.abort();
      release();
      void close().catch(() => {});
    }
  };
}
