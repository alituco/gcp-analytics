/** Preserve the browser's actual Origin. Never manufacture a trusted Origin. */
export function proxyAuthHeaders(headers: {
  cookie?: string;
  origin?: string;
}): Record<string, string> {
  return {
    ...(typeof headers.cookie === "string" ? { Cookie: headers.cookie } : {}),
    ...(typeof headers.origin === "string" ? { Origin: headers.origin } : {}),
  };
}
