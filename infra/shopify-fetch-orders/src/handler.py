"""Deployment placeholder. Deliberately does not fetch, store, or log payloads."""


def lambda_handler(event, context):
    raise RuntimeError(
        "SHOPIFY_INGESTION_NOT_CONFIGURED: bootstrap only; configure the "
        "dedicated execution role and secret, then deploy and test the fetcher "
        "before adding a schedule."
    )
