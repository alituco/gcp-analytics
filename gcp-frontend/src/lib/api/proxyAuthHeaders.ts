/** Preserve the browser's actual Origin. Never manufacture a trusted Origin. */
export function proxyAuthHeaders(headers: {
  cookie?: string;
  origin?: string;
  "x-access-context"?: string | string[];
}): Record<string, string> {
  return {
    ...(typeof headers.cookie === "string" ? { Cookie: headers.cookie } : {}),
    ...(typeof headers.origin === "string" ? { Origin: headers.origin } : {}),
    ...(typeof headers["x-access-context"] === "string"
      ? { "X-Access-Context": headers["x-access-context"] }
      : {}),
  };
}
