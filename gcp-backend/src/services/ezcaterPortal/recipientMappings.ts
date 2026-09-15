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
