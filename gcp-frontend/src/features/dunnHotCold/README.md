# Dunn Hot / Cold Analysis

Production analytics for Dunn Brothers beverage temperature mix. Authenticated
Dunn users with `analytics.read` can view data for their authorized stores. The
page uses published, completed Monday–Sunday weeks and never calculates directly
from the browser. Hot/cold percentages exclude unclassified drinks from the
denominator; unclassified quantity and net sales stay visible as a separate data
quality measure. Mapping coverage is based on classified versus unclassified
parent lines, so it does not change when the quantity/net-sales toggle changes.
The UI label is “temperature coverage” to make that definition explicit. Net
sales on the dashboard means parent item net sales plus charged modifier net
sales; both components remain stored separately in the weekly fact table.

The API is `GET /api/dunn/hot-cold-analysis` with optional `weekStart`,
`storeId`, and `weeks` query parameters. Dunn brand access, `analytics.read`,
and store authorization are enforced by the backend as well as the route gate.
The response supplies the selected/prior week, available completed weeks, Dunn
fiscal periods from `public.fiscal_periods`, item and store breakdowns, and
unclassified item detail. Week and period controls both aggregate the published
weekly serving rows; an open fiscal period is explicitly shown as period-to-date.

Admins with `dunn.plum.admin` can open **Data status** from the page toolbar;
the control and modal are not rendered for viewers. The modal reads recent
Postgres refresh/publication records from `GET /api/dunn/hot-cold-analysis/status`
without running Athena. A manual week refresh uses the separately protected
`POST /api/dunn/hot-cold-analysis/refresh` endpoint and requires an explicit
cost confirmation in the UI before starting its Athena extraction.
