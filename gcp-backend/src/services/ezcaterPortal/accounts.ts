import path from "node:path";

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
const accounts: readonly PortalAccount[] = [
  {
    key: "mooyah",
    label: "Mooyah",
    brandKey: "mooyah",
    credentialPrefix: "mooyah",
    expectedPortalAccountId: "945902",
  },
  {
    key: "rusty_taco",
    label: "Rusty Taco",
    brandKey: "rusty_taco",
    credentialPrefix: "rusty",
    expectedPortalAccountId: "943610",
  },
  {
    key: "dunn_brothers",
    label: "Dunn Brothers",
    brandKey: "dunn_brothers",
    credentialPrefix: "dunn",
    expectedPortalAccountId: "945312",
  },
];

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
