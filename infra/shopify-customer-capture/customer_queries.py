"""Shopify 2026-07 identity capture; no writes to Shopify and no sales calculations."""

ADDRESS = """id address1 address2 city company country countryCodeV2 firstName
lastName name phone province provinceCode zip latitude longitude timeZone
coordinatesValidated validationResultSummary"""
METAFIELD = "id namespace key type value jsonValue createdAt updatedAt"
EVENT = "id createdAt message __typename"
PAGE = "pageInfo { hasNextPage endCursor }"

CUSTOMER = f"""id legacyResourceId createdAt updatedAt firstName lastName displayName
note tags state locale verifiedEmail taxExempt taxExemptions dataSaleOptOut
numberOfOrders amountSpent {{ amount currencyCode }} productSubscriberStatus
multipassIdentifier lifetimeDuration
defaultEmailAddress {{ emailAddress marketingState marketingOptInLevel marketingUpdatedAt validFormat }}
defaultPhoneNumber {{ phoneNumber marketingState marketingOptInLevel marketingUpdatedAt marketingCollectedFrom
  whatsAppMarketingConsent {{ state optInLevel collectedFrom updatedAt }} }}
defaultAddress {{ {ADDRESS} }}
image {{ id url altText width height }}
statistics {{ predictedSpendTier rfmGroup }} taxSettings {{ taxId }}
lastOrder {{ id }}
companyContactProfiles {{ id title isMainContact locale createdAt updatedAt company {{ id name }} }}
addressesV2(first:5) {{ nodes {{ {ADDRESS} }} {PAGE} }}
metafields(first:5) {{ nodes {{ {METAFIELD} }} {PAGE} }}
events(first:5) {{ nodes {{ {EVENT} }} {PAGE} }}"""

ORDER = f"""id name createdAt updatedAt processedAt cancelledAt test email phone
customer {{ id }} billingAddress {{ {ADDRESS} }} shippingAddress {{ {ADDRESS} }}
note tags customAttributes {{ key value }} sourceName
purchasingEntity {{ __typename ... on Customer {{ id }}
 ... on PurchasingCompany {{ company {{ id }} contact {{ id }} location {{ id }} }} }}
metafields(first:5) {{ nodes {{ {METAFIELD} }} {PAGE} }}"""

COMPANY = f"""id name externalId note createdAt updatedAt
contacts(first:5) {{ nodes {{ id title isMainContact locale createdAt updatedAt customer {{ id }} }} {PAGE} }}
locations(first:5) {{ nodes {{ id name externalId note createdAt updatedAt phone
 billingAddress {{ address1 address2 city countryCode zip province recipient }}
 shippingAddress {{ address1 address2 city countryCode zip province recipient }} }} {PAGE} }}
metafields(first:5) {{ nodes {{ {METAFIELD} }} {PAGE} }}"""

FIELDS = {"customers": CUSTOMER, "orders": ORDER, "companies": COMPANY}
SINGULAR = {"customers": "customer", "orders": "order", "companies": "company"}
CHILDREN = {
    "customers": {"addressesV2": ADDRESS, "metafields": METAFIELD, "events": EVENT},
    "orders": {"metafields": METAFIELD},
    "companies": {
        "contacts": "id title isMainContact locale createdAt updatedAt customer { id }",
        "locations": """id name externalId note createdAt updatedAt phone
          billingAddress { address1 address2 city countryCode zip province recipient }
          shippingAddress { address1 address2 city countryCode zip province recipient }""",
        "metafields": METAFIELD,
    },
}


def list_query(entity):
    return ("query IdentityPage($after:String,$filter:String!,$first:Int!) { "
            + entity + "(first:$first,after:$after,sortKey:UPDATED_AT,query:$filter) { nodes { "
            + FIELDS[entity] + " } " + PAGE + " } }")


def child_query(entity, field):
    return ("query IdentityChildren($id:ID!,$after:String) { " + SINGULAR[entity]
            + "(id:$id) { id updatedAt " + field + "(first:100,after:$after) { nodes { "
            + CHILDREN[entity][field] + " } " + PAGE + " } } }")
