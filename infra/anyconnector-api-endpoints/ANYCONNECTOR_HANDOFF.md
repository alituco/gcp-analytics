# AnyConnector data delivery

Please send **Mooyah checks** and **operational data for Mooyah, Dunn Brothers,
and Rusty Taco** to the URLs below via **HTTPS POST**, using your existing JSON
format. We’ll review the incoming data and adjust our receiving side as needed.

| Data | POST URL |
| --- | --- |
| Mooyah checks | `https://asj9xj079d.execute-api.us-east-1.amazonaws.com/anyconnector/mooyah/tld` |
| Mooyah operations | `https://asj9xj079d.execute-api.us-east-1.amazonaws.com/anyconnector/mooyah/operations` |
| Dunn Brothers operations | `https://ibfimmdkz3.execute-api.us-east-1.amazonaws.com/prod/anyconnector/dunn_brothers/operations` |
| Rusty Taco operations | `https://08hr3yvkm0.execute-api.us-east-1.amazonaws.com/prod/anyconnector/rusty_taco/operations` |

Operations includes inventory, invoices, credit memos, transfers, payroll,
and scheduling. Please keep the existing Dunn/Rusty checks deliveries unchanged.

**Authentication — same for all four URLs:**

Please configure:

- **Partner Key Name:** `X-Partner-Key`
- **Partner Key Value:** supplied separately through a secure channel

Include these headers on each request:

```http
Content-Type: application/json
X-Partner-Key: <supplied secret>
```

An HTTP `200` means the packet was received or already retained. Retry `429`,
`5xx`, or timeouts with a delay; let us know about other errors.

Please let us know when delivery starts so we can check the incoming data.
