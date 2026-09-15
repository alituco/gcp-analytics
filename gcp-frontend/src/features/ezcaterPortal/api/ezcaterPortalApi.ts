import type { ActionResult, Dashboard } from "./types";

const basePath = "/api/admin/ezcater-portal";

export async function fetchDashboard(signal: AbortSignal): Promise<Dashboard> {
  const response = await fetch(`${basePath}/dashboard`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  const next: Dashboard & { error?: string } = await response.json();
  if (!response.ok || next.error)
    throw new Error(next.error || "Unable to refresh the staging dashboard.");
  return next;
}

// Return the status alongside the payload: connection failures can still
// include a new connection state that the UI must display.
export async function postAction(action: string, input: object = {}) {
  const response = await fetch(`${basePath}/${action}`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Ezcater-Connection": "1",
    },
    body: JSON.stringify(input),
  });
  const next: ActionResult = await response.json();
  return { ok: response.ok, result: next };
}
