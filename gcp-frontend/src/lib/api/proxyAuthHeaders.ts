type ProxyResponseHeaders = {
  getHeader(name: string): string | number | string[] | undefined;
  setHeader(name: string, value: string): unknown;
};

/** Apply before validation/upstream work so errors and artifacts are private too. */
export function privateProxyResponse(res: ProxyResponseHeaders): void {
  res.setHeader("Cache-Control", "private, no-store");
  const previous = res.getHeader("Vary");
  const fields = (
    Array.isArray(previous) ? previous.join(",") : String(previous ?? "")
  )
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);
  if (fields.includes("*")) {
    res.setHeader("Vary", "*");
    return;
  }
  for (const field of ["Cookie", "X-Act-As-User", "X-Access-Context"]) {
    if (!fields.some((prior) => prior.toLowerCase() === field.toLowerCase()))
      fields.push(field);
  }
  res.setHeader("Vary", fields.join(", "));
}

/** Preserve the browser's actual Origin. Never manufacture a trusted Origin. */
export function proxyAuthHeaders(headers: {
  cookie?: string;
  origin?: string;
  "x-access-context"?: string | string[];
  "x-act-as-user"?: string | string[];
}): Record<string, string> {
  const target = headers["x-act-as-user"];
  // Dropping an invalid target would turn the request into a real-admin request.
  // Proxies must reject it before sending the authenticated cookie upstream.
  if (
    target !== undefined &&
    (typeof target !== "string" ||
      !/^[1-9]\d*$/.test(target) ||
      !Number.isSafeInteger(Number(target)))
  ) {
    throw new Error("Invalid impersonation header");
  }
  return {
    ...(typeof headers.cookie === "string" ? { Cookie: headers.cookie } : {}),
    ...(typeof headers.origin === "string" ? { Origin: headers.origin } : {}),
    ...(typeof headers["x-access-context"] === "string"
      ? { "X-Access-Context": headers["x-access-context"] }
      : {}),
    ...(target !== undefined ? { "X-Act-As-User": target } : {}),
  };
}
