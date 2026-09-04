# Dunn QU Checks

This development-stage module lets a Dunn Brothers user search archived Dunn
QU checks and open the operational receipt detail stored for one check.
It is intentionally read-only.

## Access and release stage

- Page: `/app/analytics/dunn-historical-checks`
- Module ID: `dunn-historical-checks`
- Required capability: `analytics.read`
- Required brand: `dunn_brothers`
- Release stage: development/staging only

Both the central analytics registry and the authenticated page guard enforce
Dunn-only access. The backend must independently enforce the same brand and
capability rules. Rusty-only users cannot open the module, and production does
not expose it while its registry stage remains `development`.

## API contract

### List

`GET /api/dunn/historical-checks`

Required query parameters are `startDate` and `endDate`. The viewer exposes
optional `storeId` and `checkId` filters. Pagination uses an opaque `cursor`
and a default `limit` of 50, with a maximum requested `limit` of 100. Date
ranges may not exceed 366 inclusive calendar days.

The response returns `checks[]` and:

```json
{
  "page": {
    "hasMore": true,
    "nextCursor": "opaque-token"
  }
}
```

The frontend never inspects or constructs a cursor. Previous-page navigation
keeps the cursor used for each earlier page in memory and reissues that page's
request.

Store choices come from `GET /api/dunn/historical-checks/stores`, not the
general active-store endpoint. It returns only authorized Dunn stores that have
imported checks, including inactive historical locations. Inactive options are
marked as closed in the selector. Its authorized availability range seeds the
initial seven-day search, so an archive does not appear empty merely because
the current date is later than its latest imported check.

### Detail

`GET /api/dunn/historical-checks/:historicalCheckId`

The path uses the backend's immutable internal historical-check ID rather than
the POS check ID, which may be duplicated across stores or dates. Detail repeats
the list metadata and may include canonical line items plus sanitized receipt
text.

The source check ID, reference number, and check number remain separate fields.
The list prefers the human-facing check number, then reference number, as its
label. It never uses either source-facing value as the receipt-detail route
key.

Clicking a check opens a modal containing only its sanitized source receipt
text (or an explicit unavailable message). The list stays in place behind the
modal; it does not navigate to a separate detail dashboard.

Filtered-period totals come from
`GET /api/dunn/historical-checks/summary`. The viewer displays gross sales,
discounts, net sales, tax, and tips across every matching authorized check,
independently of list pagination. Service charges, amount due, and amount paid
remain in the API contract but are intentionally not presented in this view.

## Receipt safety

- Customer, payment, card, and tender information is not part of the API
  contract and must be removed by the backend.
- The default detail view renders backend-sanitized source receipt text as text
  in a `<pre>` element. It never interprets the source receipt as HTML.
- Parsed line items remain available in the API contract but are intentionally
  not rendered in the receipt-only V1 modal.
- Monetary values stay as strings across the API boundary and are formatted
  only for display.
- The frontend does not recalculate receipt totals or infer missing values.

## Deliberate exclusions

- Editing, voiding, or replaying checks
- Exporting receipt payloads
- Customer and payment data
- Offset/page-number pagination
- Production release
