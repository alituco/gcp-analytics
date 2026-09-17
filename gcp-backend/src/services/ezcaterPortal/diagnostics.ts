const codes = new Set([
  "AUTH_REQUIRED",
  "BROWSER_REQUIRED",
  "TRANSIENT",
  "ACCOUNT_MISMATCH",
  "QUERY_REJECTED",
  "REQUEST_FAILED",
  "EXTRACTION_FAILED",
  "TIMEOUT",
  "HOST_UNAVAILABLE",
  "VALIDATION_FAILED",
  "DATABASE_FAILED",
  "UPLOAD_FAILED",
  "CONFIGURATION_FAILED",
  "INTERNAL",
]);
export function diagnostic(
  context: {
    accountKey?: string;
    runId?: string;
    paymentId?: string;
    stage: string;
  },
  code: string,
) {
  // Deliberate allowlist: never log exceptions, stacks, URLs, cookies or payloads.
  const safeId = (v?: string) =>
    v && /^[a-zA-Z0-9_-]{1,64}$/.test(v) ? v : undefined;
  console.warn(
    JSON.stringify({
      event: "ezcater_failure",
      accountKey: safeId(context.accountKey),
      runId: safeId(context.runId),
      paymentId: safeId(context.paymentId),
      stage: safeId(context.stage) || "unknown",
      code: codes.has(code.toUpperCase()) ? code.toUpperCase() : "INTERNAL",
    }),
  );
}
