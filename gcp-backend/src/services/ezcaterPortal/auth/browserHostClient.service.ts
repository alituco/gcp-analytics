// Server-only transport. Never return the token or cookie-bearing reply to logs.
import { diagnostic } from "../diagnostics";
export function browserHostConfigured() {
  return Boolean(process.env.EZCATER_BROWSER_HOST_URL);
}

export async function browserHostStep(
  accountKey: string,
  id: string,
  input: Record<string, unknown>,
): Promise<{
  status: string;
  error?: string;
  state?: Record<string, unknown>;
}> {
  const url = process.env.EZCATER_BROWSER_HOST_URL;
  const token = process.env.EZCATER_BROWSER_HOST_TOKEN;
  if (!url || !token || token.length < 32)
    throw new Error("Configure the private ezCater browser host and token.");
  try {
    // Do not retry POSTs: a lost response may already have requested a code.
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ accountKey, id, input }),
      signal: AbortSignal.timeout(95_000),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (!result || typeof result.status !== "string") throw new Error();
    return result;
  } catch {
    diagnostic({ accountKey, stage: "browser_host" }, "HOST_UNAVAILABLE");
    throw new Error(
      "Host browser unavailable or login ended. Check the host service and connect again.",
    );
  }
}
