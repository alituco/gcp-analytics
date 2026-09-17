import path from "node:path";
import accountDefinitions from "./accounts.json";

export type PortalAccount = {
  key: string;
  label: string;
  brandKey: string;
  credentialPrefix: string;
  expectedPortalAccountId?: string;
};

// Add future logins here plus verified recipient mappings. The database and UI
// operate on account keys, not a two-brand enum. Never accept credential names,
// filesystem paths, or arbitrary account definitions from a browser request.
const accounts: readonly PortalAccount[] = accountDefinitions;

export function getPortalAccount(key: string): PortalAccount {
  const account = accounts.find((item) => item.key === key);
  if (!account) throw new Error("Choose a configured ezCater account.");
  const override =
    process.env[
      `EZCATER_PORTAL_${account.credentialPrefix.toUpperCase()}_ACCOUNT_ID`
    ]?.trim();
  if (override && !/^\d{1,20}$/.test(override))
    throw new Error("Invalid configured ezCater portal identity.");
  return {
    ...account,
    expectedPortalAccountId: override || account.expectedPortalAccountId,
  };
}

export function listPortalAccounts() {
  return accounts.map(({ key, label, brandKey }) => ({ key, label, brandKey }));
}

export function legacyStorageRoot() {
  return path.resolve(
    process.env.EZCATER_PORTAL_STATE_DIR || "../scratch/ezcater-portal-private",
  );
}

export function accountStorage(key: string) {
  return path.join(legacyStorageRoot(), "accounts", getPortalAccount(key).key);
}
