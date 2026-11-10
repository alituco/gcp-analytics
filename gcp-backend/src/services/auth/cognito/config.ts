export type AuthMode = "legacy" | "hybrid" | "cognito";
export type CognitoConfig = {
  mode: Exclude<AuthMode, "legacy">;
  region: string;
  poolId: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  domain: string;
  callbackUrl: string;
  logoutUrl: string;
  publicOrigin: string;
  encryptionKey: Buffer;
  encryptionKeyVersion: string;
};

export function getAuthMode(env = process.env): AuthMode {
  const mode = env.AUTH_MODE ?? "legacy";
  if (!["legacy", "hybrid", "cognito"].includes(mode)) {
    throw new Error("AUTH_MODE must be legacy, hybrid, or cognito");
  }
  return mode as AuthMode;
}

export function getCognitoConfig(env = process.env): CognitoConfig | null {
  const mode = getAuthMode(env);
  if (mode === "legacy") return null;
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing Cognito setting ${name}`);
    return value;
  };
  const region = required("COGNITO_REGION");
  const poolId = required("COGNITO_USER_POOL_ID");
  if (
    !/^[a-z]{2}-[a-z]+-\d+$/.test(region) ||
    !poolId.startsWith(`${region}_`) ||
    !/^[\w-]+$/.test(poolId)
  ) {
    throw new Error("Cognito region and user pool do not match");
  }
  const origin = new URL(required("AUTH_PUBLIC_ORIGIN"));
  if (
    origin.href !== `${origin.origin}/` ||
    origin.username ||
    origin.password ||
    (origin.protocol !== "https:" &&
      !(origin.protocol === "http:" && origin.hostname === "localhost"))
  ) {
    throw new Error(
      "AUTH_PUBLIC_ORIGIN must be HTTPS (HTTP localhost is permitted)",
    );
  }
  const domain = new URL(required("COGNITO_DOMAIN"));
  if (
    domain.protocol !== "https:" ||
    domain.href !== `${domain.origin}/` ||
    domain.username ||
    domain.password
  ) {
    throw new Error("COGNITO_DOMAIN must be an HTTPS origin");
  }
  const callbackUrl = required("COGNITO_CALLBACK_URL");
  const logoutUrl = required("COGNITO_LOGOUT_URL");
  const callback = new URL(callbackUrl);
  const logout = new URL(logoutUrl);
  if (
    callback.origin !== origin.origin ||
    logout.origin !== origin.origin ||
    callback.hash ||
    callback.search ||
    callback.pathname !== "/api/auth/cognito/callback" ||
    logout.hash ||
    logout.search ||
    logout.pathname !== "/"
  ) {
    throw new Error(
      "Cognito redirect URLs must match the configured application origin and routes",
    );
  }
  const encodedKey = required("AUTH_SESSION_ENCRYPTION_KEY");
  const encryptionKey = Buffer.from(encodedKey, "base64");
  if (
    encryptionKey.length !== 32 ||
    encryptionKey.toString("base64") !== encodedKey
  ) {
    throw new Error("AUTH_SESSION_ENCRYPTION_KEY must be a 32-byte base64 key");
  }
  const encryptionKeyVersion = env.AUTH_SESSION_ENCRYPTION_KEY_VERSION ?? "v1";
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(encryptionKeyVersion))
    throw new Error("Invalid auth encryption key version");
  return {
    mode,
    region,
    poolId,
    issuer: `https://cognito-idp.${region}.amazonaws.com/${poolId}`,
    clientId: required("COGNITO_CLIENT_ID"),
    clientSecret: required("COGNITO_CLIENT_SECRET"),
    domain: domain.origin,
    callbackUrl,
    logoutUrl,
    publicOrigin: origin.origin,
    encryptionKey,
    encryptionKeyVersion,
  };
}
