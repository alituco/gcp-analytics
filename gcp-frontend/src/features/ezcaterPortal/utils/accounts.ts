import type { PortalAccount } from "../api/types";

/** URL preferences can only select an account returned by the admin endpoint. */
export function initialAccount(
  accounts: readonly PortalAccount[],
  requested: string | string[] | undefined,
): PortalAccount | null {
  return (
    (typeof requested === "string"
      ? accounts.find((account) => account.key === requested)
      : undefined) ||
    accounts.find((account) => account.key === "rusty_taco") ||
    accounts[0] ||
    null
  );
}
