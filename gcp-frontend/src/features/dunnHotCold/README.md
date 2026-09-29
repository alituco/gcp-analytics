# Dunn Hot / Cold Analysis

Production analytics for Dunn Brothers beverage temperature mix. Authenticated
Dunn users with `analytics.read` can view data for their authorized stores. The
page uses daily published Monday–Sunday week aggregates, including the current
week to date through the latest complete business day. It never calculates
source data directly from the browser. Hot/cold percentages exclude unclassified drinks from the
denominator; unclassified quantity and net sales stay visible as a separate data
quality measure. Mapping coverage is based on classified versus unclassified
parent lines, so it does not change when the quantity/net-sales toggle changes.
The UI label is “temperature coverage” to make that definition explicit. Net
sales on the dashboard means parent item net sales plus charged modifier net
sales; both components remain stored separately in the weekly fact table.

The API is `GET /api/dunn/hot-cold-analysis` with optional `weekStart`,
`storeId`, and `weeks` query parameters. Dunn brand access, `analytics.read`,
and store authorization are enforced by the backend as well as the route gate.
The response supplies the selected/prior week, available published weeks, a rolling 12-week trend, Dunn
fiscal periods from `public.fiscal_periods`, item and store breakdowns, and
unclassified item detail. Week and period controls both aggregate the published
weekly serving rows; an open fiscal period is explicitly shown as period-to-date.

Admins with `dunn.plum.admin` can open **Data status** from the page toolbar;
the control and modal are not rendered for viewers. The modal reads recent
Postgres refresh/publication records from `GET /api/dunn/hot-cold-analysis/status`
without running Athena. A manual week refresh uses the separately protected
`POST /api/dunn/hot-cold-analysis/refresh` endpoint and requires an explicit
cost confirmation in the UI before starting its Athena extraction.

The week view charts the last 12 calendar weeks ending with the selected week;
the period view retains fiscal year-to-date periods. Partial weeks show their
actual data-through date and omit comparisons with a full prior week. Daily
refresh republishes item and store breakdowns alongside the aggregate totals.

POS-item and store bars label both percentages and include a red/hot, blue/cold
legend. The white marker shows the combined mix for the stores shown, weighted
by the selected measure, not the arithmetic average of store percentages. Stores
can be sorted by highest hot or cold percentage, quantity/net sales, or name.

Unclassified items are rendered as a selectable HTML table. **Copy table** puts
both a rich HTML table and tab-separated text on the clipboard for email and
spreadsheets, preserving item IDs/names, quantities and net sales. If rich copy
is unsupported, plain text is used; manual selection remains available.
