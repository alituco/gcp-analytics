"""Dated Shopify sales agreements; all nested pagination is explicit and checked.

Scheduled capture opts in with FINANCIAL_HISTORY_ENABLED. Initial histories are embedded in order pages;
continuations live in manifest.financialObjects, not bronze's order/item objects.
"""

from ingestion import connection
from shopify_api import SafeTestError

SALE_FIELDS = """
  id actionType lineType quantity
  totalAmount { shopMoney { amount currencyCode } }
  totalDiscountAmountBeforeTaxes { shopMoney { amount currencyCode } }
  totalDiscountAmountAfterTaxes { shopMoney { amount currencyCode } }
  totalTaxAmount { shopMoney { amount currencyCode } }
  ... on ProductSale { lineItem { id } }
"""
AGREEMENT_FIELDS = """
  id happenedAt reason
  ... on RefundAgreement {
    refund { id createdAt processedAt updatedAt totalRefundedSet { shopMoney { amount currencyCode } } }
  }
  sales(first: 5) { nodes { SALE_FIELDS } pageInfo { hasNextPage endCursor } }
""".replace("SALE_FIELDS", SALE_FIELDS)
AGREEMENTS = """
  agreements(first: 1) {
    edges { cursor node { AGREEMENT_FIELDS } }
    pageInfo { hasNextPage endCursor }
  }
""".replace("AGREEMENT_FIELDS", AGREEMENT_FIELDS)
AGREEMENT_QUERY = """
query MoreAgreements($id: ID!, $after: String) {
  order(id: $id) { id updatedAt AGREEMENTS }
}
""".replace("AGREEMENTS", AGREEMENTS.replace("first: 1", "first: 1, after: $after"))
SALES_QUERY = """
query MoreAgreementSales($id: ID!, $beforeAgreement: String, $after: String) {
  order(id: $id) {
    id updatedAt
    agreements(first: 1, after: $beforeAgreement) {
      nodes {
        id happenedAt reason
        sales(first: 50, after: $after) { nodes { SALE_FIELDS } pageInfo { hasNextPage endCursor } }
      }
    }
  }
}
""".replace("SALE_FIELDS", SALE_FIELDS)


def enrich_query(query):
    return query.replace("orders(first: 10", "orders(first: 5").replace(
        "      lineItems(first: 10)", AGREEMENTS + "\n      lineItems(first: 10)")


def parent(payload, order):
    value = payload["data"].get("order") or {}
    if value.get("id") != order["id"] or value.get("updatedAt") != order["updatedAt"]:
        raise SafeTestError("shopify", "ORDER_CHANGED_DURING_FINANCIAL_PAGINATION")
    return value


def collect_history(order, api, save):
    value, previous = order.get("agreements"), None
    agreements_seen, cursors_seen, sales_seen = set(), set(), set()
    counts = {"agreementCount": 0, "saleCount": 0}
    while True:
        if not isinstance(value, dict) or not isinstance(value.get("edges"), list):
            raise SafeTestError("shopify", "INCOMPLETE_AGREEMENTS")
        edges = value["edges"]
        nodes, next_cursor = connection({"nodes": [e.get("node") for e in edges],
                                         "pageInfo": value.get("pageInfo")}, agreements_seen)
        for edge, agreement in zip(edges, nodes):
            cursor = edge.get("cursor")
            if not cursor or cursor in cursors_seen:
                raise SafeTestError("shopify", "REPEATED_AGREEMENT_CURSOR")
            cursors_seen.add(cursor)
            counts["agreementCount"] += 1
            sales, after = connection(agreement.get("sales"), sales_seen)
            counts["saleCount"] += len(sales)
            sale_cursors = set()
            while after:
                if after in sale_cursors:
                    raise SafeTestError("shopify", "REPEATED_SALE_CURSOR")
                sale_cursors.add(after)
                variables = {"id": order["id"], "beforeAgreement": previous, "after": after}
                payload = api.query(SALES_QUERY, variables)
                found = parent(payload, order).get("agreements", {}).get("nodes", [])
                if len(found) != 1 or any(found[0].get(k) != agreement.get(k)
                                          for k in ("id", "happenedAt", "reason")):
                    raise SafeTestError("shopify", "AGREEMENT_CHANGED_DURING_PAGINATION")
                sales, after = connection(found[0].get("sales"), sales_seen)
                counts["saleCount"] += len(sales)
                save("financial_sales", SALES_QUERY, variables, payload)
            previous = cursor
        if not next_cursor:
            break
        if next_cursor != previous:
            raise SafeTestError("shopify", "INCONSISTENT_AGREEMENT_CURSOR")
        variables = {"id": order["id"], "after": next_cursor}
        payload = api.query(AGREEMENT_QUERY, variables)
        value = parent(payload, order).get("agreements")
        save("financial_agreements", AGREEMENT_QUERY, variables, payload)
    return counts
