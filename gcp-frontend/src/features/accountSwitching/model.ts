import { canonicalAccountId } from "../../lib/access/client";

export type DirectoryAccount = {
  id: number;
  email: string;
  displayName: string;
  isActive: boolean;
  authorizationVersion: number;
  canSwitch: boolean;
  unavailableReason?: string;
};

export function parseDirectory(value: unknown): {
  accounts: DirectoryAccount[];
  nextCursor: string | null;
} {
  const data = value as { accounts?: DirectoryAccount[]; nextCursor?: unknown };
  if (
    !data ||
    !Array.isArray(data.accounts) ||
    !(data.nextCursor === null || typeof data.nextCursor === "string") ||
    new Set(data.accounts.map((account) => account?.id)).size !==
      data.accounts.length ||
    data.accounts.some(
      (account) =>
        !account ||
        canonicalAccountId(account.id) !== account.id ||
        typeof account.email !== "string" ||
        !account.email.trim() ||
        typeof account.displayName !== "string" ||
        typeof account.isActive !== "boolean" ||
        ![1, 2].includes(account.authorizationVersion) ||
        typeof account.canSwitch !== "boolean" ||
        (account.canSwitch && !account.isActive) ||
        (account.unavailableReason !== undefined &&
          typeof account.unavailableReason !== "string"),
    )
  )
    throw new Error("Account search is unavailable.");
  return {
    accounts: data.accounts,
    nextCursor: data.nextCursor as string | null,
  };
}

/** Keyboard selection never lands on an account the directory disallows. */
export function nextAccountIndex(
  accounts: DirectoryAccount[],
  current: number,
  direction: 1 | -1,
): number {
  if (!accounts.length) return -1;
  const start = current < 0 ? (direction === 1 ? -1 : 0) : current;
  for (let offset = 1; offset <= accounts.length; offset++) {
    const index =
      (start + direction * offset + accounts.length) % accounts.length;
    if (accounts[index]?.canSwitch) return index;
  }
  return -1;
}

export function accountInitials(account: DirectoryAccount): string {
  const name = account.displayName.trim();
  const parts = (name || account.email.split("@")[0])
    .split(/[\s._-]+/)
    .filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}
