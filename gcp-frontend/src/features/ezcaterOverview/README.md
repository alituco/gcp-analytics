# ezCater overview

Admin-only beta analytics for Rusty and Dunn, scoped on the server to authorized
brand and store IDs. Both page navigation and API enforce administrator access.

Fulfillment dates (workbook Event Date), not payment dates, are the reporting basis. Order earnings use the
existing `ezcater_portal_order_earnings` view (latest observation per account/order)
and its event date. Later payments do not move orders into later reporting weeks.
Orders without an event date are excluded, not assigned a payment date. Cash paid uses all imported payment statements in the
selected period; it is not the same as net earnings or an unpaid balance.

Only payments linked to a verified source snapshot/store are included. The
overview does not claim full source coverage while imports are pending/failed.
Marketplace fee tax is a positive charge in the workbook and is displayed as a
deduction; other fields preserve source signs. Missing source money fields contribute zero; any difference from source net
earnings appears as an unreconciled difference. Statement advertising is shown
separately and is not subtracted a second time from order net earnings.

No schema migrations, scraper changes, raw customer data, external API calls,
or new scheduled jobs. Amounts are accumulated as integer cents.

Backend tests: `node --import tsx --test src/services/ezcaterOverview/*.test.ts`.
