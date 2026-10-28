# Create the shared AnyConnector secret

Please create **one AWS Secrets Manager secret** for both
`anyconnector-checks-webhook` and `anyconnector-operations-webhook`.
All enabled brands use this same secret.

## 1. Prepare the credentials

Use the credentials already saved in Bitwarden, if available.
Otherwise, generate the shared secret on your Mac by running this in Terminal:

```bash
python3 -c 'import secrets; print(secrets.token_hex(32), end="")' | pbcopy
```

This copies a new 64-character random secret to your clipboard; nothing appears
in Terminal. Save it in your team's Bitwarden as a Secret named
`anyconnector/webhook/secret`, with `keyId: anyconnector-v1` in its notes.
Use this same value in AWS below.

## 2. Create the AWS secret

1. Open **AWS Secrets Manager** in account **377790490017**.
2. Select **US East (N. Virginia) — us-east-1**.
3. Choose **Store a new secret → Other type of secret**.
4. Under **Key/value pairs**, add the two fields below, using the exact spelling:

   | Key | Value |
   | --- | --- |
   | `keyId` | `anyconnector-v1` (or the key ID already agreed with AnyConnector) |
   | `sharedSecret` | The generated secret saved in Bitwarden |

5. Select encryption key **aws/secretsmanager**, then **Next**.
6. Set **Secret name** to exactly **`anyconnector/webhook/secret`**.
7. Leave **automatic rotation off**, click **Next**, then **Store**.

If this AWS secret already exists, verify the existing credentials rather than
overwriting them. Both fields belong inside one secret; no separate secret per
brand or Lambda is needed.

## 3. Finish

- Send Ali confirmation and the **secret ARN**, without sending its value.
- For the documented partner-key method, share `sharedSecret` securely and
  configure the header name `X-Partner-Key`. The sender supplies its exact value
  in that header; no timestamp, signature, or key ID header is required.
- Keep both `keyId` and `sharedSecret` fields in AWS. They remain required by
  the receiver and preserve compatibility with existing HMAC senders.
- Both Lambdas already reference this secret. Authenticated endpoint testing is the
  next step; creating the secret alone does not verify delivery.

[AWS console instructions](https://docs.aws.amazon.com/secretsmanager/latest/userguide/create_secret.html)

Next: [Set up the API endpoints](../anyconnector-api-endpoints/README.md).
