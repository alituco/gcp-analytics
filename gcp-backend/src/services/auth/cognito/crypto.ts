import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { CognitoConfig } from "./config";
import { AuthError } from "./errors";
export const randomToken = () => randomBytes(32).toString("base64url");
export const hashToken = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");
export const isOpaqueSession = (value: unknown): value is string =>
  typeof value === "string" && /^s1\.[A-Za-z0-9_-]{43}$/.test(value);
export const isRandomToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export function secureEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function encryptSecret(
  value: string,
  context: string,
  config: CognitoConfig,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.encryptionKey, iv);
  cipher.setAAD(Buffer.from(`${config.encryptionKeyVersion}:${context}`));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    config.encryptionKeyVersion,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}
export function decryptSecret(
  value: string,
  context: string,
  config: CognitoConfig,
): string {
  try {
    const [version, iv, tag, body, extra] = value.split(".");
    if (
      version !== config.encryptionKeyVersion ||
      !iv ||
      !tag ||
      !body ||
      extra
    )
      throw new Error("invalid envelope");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      config.encryptionKey,
      Buffer.from(iv, "base64url"),
    );
    decipher.setAAD(Buffer.from(`${version}:${context}`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Never expose ciphertext, decrypted material, or key details in errors.
    throw new AuthError("AUTH_UNAVAILABLE", 503);
  }
}
export function safeReturnTo(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\/app(?:\/|$)/.test(value) ||
    value.length > 2048 ||
    value.includes("\\") ||
    [...value].some((character) => character.charCodeAt(0) <= 32)
  )
    return "/app";
  const parsed = new URL(value, "https://application.invalid");
  if (
    parsed.origin !== "https://application.invalid" ||
    !/^\/app(?:\/|$)/.test(parsed.pathname) ||
    /%(?:0[0-9a-f]|1[0-9a-f]|20|5c)/i.test(parsed.pathname)
  )
    return "/app";
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
