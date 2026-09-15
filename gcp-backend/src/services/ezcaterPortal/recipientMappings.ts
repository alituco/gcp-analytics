/**
 * Verified against payment recipientId, every order caterer.id/storeNumber, and
 * workbook Store Number in the September 8, 2026 Rusty payout extraction.
 * These are portal numeric IDs, NOT the official API's caterer UUIDs.
 * New recipients must be verified explicitly; never route using fuzzy names.
 */
export const RUSTY_PORTAL_RECIPIENTS: Readonly<Record<string, string>> = {
  "264784": "3769",
  "264789": "3830",
  "259411": "3848",
  "271693": "536",
  "338920": "3773",
  "143853": "3771",
  "264786": "3826",
  "299420": "3825",
  "264790": "3770",
  "399538": "3972",
  "354686": "3898",
  "299421": "3856",
  "250720": "3877",
  "250719": "3838",
  "342435": "3876",
  "262207": "3852",
  "250707": "3809",
  "371366": "3970",
  "371169": "3958",
  "342434": "3858",
};

/**
 * Verified 2026-09-15 against one latest payment per recipient, every linked
 * order's caterer.id/storeNumber, workbook Store Number, and the Dunn store
 * roster. Thirty recipients appeared across 1,459 historical payment headers.
 * Identity verification does not waive financial reconciliation: Davenport
 * payment 16853001 is an adjustment and must remain needs_review.
 */
export const DUNN_PORTAL_RECIPIENTS: Readonly<Record<string, string>> = {
  "340185": "235",
  "344740": "41",
  "340187": "6",
  "383056": "252",
  "399531": "253",
  "344733": "7",
  "252519": "199",
  "344753": "120",
  "344759": "186",
  "344770": "237",
  "382058": "236",
  "344741": "42",
  "344743": "51",
  "340188": "219",
  "340184": "247",
  "344755": "150",
  "344761": "190",
  "344765": "221",
  "340183": "238",
  "340186": "152",
  "344734": "20",
  "367732": "249",
  "344744": "52",
  "344736": "23",
  "344735": "22",
  "344768": "227",
  "344763": "217",
  "344764": "220",
  "340189": "159",
  "344738": "31",
};

export type VerifiedRecipient = { brandKey: string; storeKey: string };

/** Account membership does not prove brand ownership. Only verified pairs route. */
export const PORTAL_RECIPIENTS: Readonly<
  Record<string, Readonly<Record<string, VerifiedRecipient>>>
> = {
  rusty_taco: Object.fromEntries(
    Object.entries(RUSTY_PORTAL_RECIPIENTS).map(([recipient, storeKey]) => [
      recipient,
      { brandKey: "rusty_taco", storeKey },
    ]),
  ),
  dunn_brothers: Object.fromEntries(
    Object.entries(DUNN_PORTAL_RECIPIENTS).map(([recipient, storeKey]) => [
      recipient,
      { brandKey: "dunn_brothers", storeKey },
    ]),
  ),
};

export function verifiedPortalRecipient(
  accountKey: string,
  recipientId: string,
) {
  return PORTAL_RECIPIENTS[accountKey]?.[recipientId] ?? null;
}

export function normalizeStoreNumber(value: unknown): string | null {
  const normalized = String(value ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
  return normalized || null;
}
