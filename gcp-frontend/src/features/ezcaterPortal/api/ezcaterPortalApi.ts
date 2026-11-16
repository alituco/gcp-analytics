import { accessFetch } from "@/src/lib/access/client";
import type {
  ActionResult,
  Dashboard,
  PaymentDetail,
  PortalAccount,
} from "./types";

const basePath = "/api/admin/ezcater-portal";

function accountPath(accountKey: string, action: string): string {
  if (!accountKey || accountKey === "." || accountKey === "..")
    throw new Error("Choose an ezCater account.");
  return `${basePath}/${encodeURIComponent(accountKey)}/${encodeURIComponent(action)}`;
}

export async function fetchAccounts(
  signal: AbortSignal,
): Promise<PortalAccount[]> {
  const response = await accessFetch(`${basePath}/accounts`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  const next: { accounts?: PortalAccount[]; error?: string } =
    await response.json();
  if (!response.ok || next.error)
    throw new Error(next.error || "Unable to load ezCater accounts.");
  if (
    !Array.isArray(next.accounts) ||
    next.accounts.some(
      (account) =>
        !account ||
        typeof account.key !== "string" ||
        !account.key.trim() ||
        [".", ".."].includes(account.key) ||
        typeof account.label !== "string" ||
        !account.label.trim() ||
        typeof account.brandKey !== "string" ||
        !account.brandKey.trim(),
    ) ||
    new Set(next.accounts.map((account) => account.key)).size !==
      next.accounts.length
  )
    throw new Error(
      "The ezCater account list is invalid. Refresh to try again.",
    );
  return next.accounts;
}

export async function fetchDashboard(
  accountKey: string,
  signal: AbortSignal,
): Promise<Dashboard> {
  const response = await accessFetch(accountPath(accountKey, "dashboard"), {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  const next: Dashboard & { error?: string } = await response.json();
  if (!response.ok || next.error)
    throw new Error(next.error || "Unable to refresh the dashboard.");
  if (next.account?.key !== accountKey)
    throw new Error(
      "The dashboard does not match the selected ezCater account.",
    );
  return next;
}

export async function fetchPaymentDetail(
  accountKey: string,
  paymentId: string,
  signal: AbortSignal,
): Promise<PaymentDetail> {
  if (!paymentId.trim()) throw new Error("Choose a payment.");
  const query = new URLSearchParams({ paymentId });
  const response = await accessFetch(
    `${accountPath(accountKey, "payment")}?${query}`,
    {
      credentials: "include",
      cache: "no-store",
      signal,
    },
  );
  const next: PaymentDetail & { error?: string } = await response.json();
  if (!response.ok || next.error)
    throw new Error(next.error || "Unable to load payment details.");
  if (next.payment?.paymentId !== paymentId || !Array.isArray(next.orders))
    throw new Error("The payment response is invalid.");
  return next;
}

// Return the status alongside the payload: connection failures can still
// include a new connection state that the UI must display.
export async function postAction(
  accountKey: string,
  action: string,
  input: object = {},
  signal?: AbortSignal,
) {
  const response = await accessFetch(accountPath(accountKey, action), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Ezcater-Connection": "1",
    },
    body: JSON.stringify(input),
    signal,
  });
  const next: ActionResult = await response.json();
  return { ok: response.ok, result: next };
}
