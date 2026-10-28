# AnyConnector ingestion E2E validation — 2026-09-30

**Vendor compatibility release: both Lambdas deployed; all four endpoints
passed 98 cases / 160 HTTP requests with zero failures.** Static `X-Partner-Key`
authentication, documented `CREDIT` packets, and both TLD shapes now work.
The simple [sender handoff](ANYCONNECTOR_HANDOFF.md) uses the documented
partner-key header. Existing HMAC support remains available.

## Latest results

| Endpoint | API / stage | Cases | HTTP requests |
| --- | --- | ---: | ---: |
| Mooyah checks | `asj9xj079d` / `$default` | 23 passed | 37 |
| Mooyah operations | `asj9xj079d` / `$default` | 25 passed | 41 |
| Dunn Brothers operations | `ibfimmdkz3` / `prod` | 25 passed | 41 |
| Rusty Taco operations | `08hr3yvkm0` / `prod` | 25 passed | 41 |

Run `e2e-358458580fe342d38f36de81a5495f6a` ran **23:37:47–23:38:35 UTC**
on September 30 and retained **62 marked synthetic
objects: 37 normal landing and 25 quarantine**. Exact timestamps, responses,
checksums, object keys, versions, deployed code hashes, and the object manifest
are in [e2e-partner-key-results-2026-09-30.json](e2e-partner-key-results-2026-09-30.json).

Only the two Lambda code packages were changed. API routes, IAM, environment
variables, secret values, schedules, and existing Dunn/Rusty checks receivers
were not modified. API control-plane inspection remains denied, so route
throttles and integration IDs were not independently read. Routing behavior
and all four URLs were tested over HTTP.

## Coverage

For each of the four endpoints:

- Six existing HMAC rejection cases plus wrong/empty partner keys and mixed
  authentication headers. Every case returned the expected 400/401 and its
  calculated landing object did not exist.
- Partner-key JSON/gzip intake and existing HMAC JSON/gzip compatibility.
  Gzip used `application/octet-stream` with `Content-Encoding: gzip`.
- Independent S3 reads verified exact original bytes, content type/encoding,
  selected metadata, receipt identity, and expected brand/date path.
- Duplicate retries for every stored case returned `duplicate` and preserved
  the S3 VersionId, ETag, LastModified, and metadata.
- Partner-key quarantine cases covered unknown packet types, wrong dataset,
  another brand's client name, malformed JSON, and invalid gzip.

Checks covered the `POSTRANS` envelope and top-level `checks` array with both
authentication methods; JSON/gzip without a sender message ID used the wire
hash correctly. An invalid top-level checks shape was quarantined, as was an
explicit unsupported `packetType` even when a `checks` array was present.
Metadata identified the authentication method; only HMAC stored `auth-timestamp`.

Operations covered the six documented types `INVENTORY`, `INVOICE`, `CREDIT`,
`TRANSFER`, `PAYROLL`, and `SCHEDULE` using `packetData.packetDataArray`.
The legacy `CREDIT_MEMO` alias and HMAC remained valid. Literal placeholder
client name `TEMP` was quarantined intentionally; real brand aliases remain
required when a client name is supplied. Tests used `MOOYAH`/`MOOYAH_BURGER`,
`DBC`, and `RUSTYTACO`.

Preflight verified account `377790490017`, bucket `gcp-lake-dev` in `us-west-1`,
empty bucket notification configuration, active Lambda code hashes, and the
expected destination/shared-secret settings. Deployed ZIP source was compared
with the reviewed local source. All **70 checks + 46 operations offline tests**
and compilation passed before deployment. Previous deployed ZIPs were saved
locally for rollback; restoring them requires coordinating partner-key senders
because those versions only support HMAC and do not recognize `CREDIT`.

## Lambda logs

The bounded CloudWatch review covered both Lambda groups during this run:

| Lambda | Unauthorized | Normal storage | Quarantined | Duplicate |
| --- | ---: | ---: | ---: | ---: |
| Checks | 9 | 7 | 7 | 14 |
| Operations | 27 | 30 | 18 | 48 |

Counts matched all 160 test requests across 644 log events. No shared secret, authentication-header
names, or synthetic private payload markers were found. Raw log
messages were not copied into the report. This is a review of the test window,
not an account-wide logging audit.

## Retained synthetic data

Valid packets contain empty `checks`, `packetData.checks`, or `packetData.packetDataArray`,
`testOnly: true`, `siteIdenNo: TEST_ONLY`, `schemaInfo.envName: TEST_ONLY`, and
unique run/case markers. No real transactions, stock values, payroll records,
or schedules were sent. Malformed probes also carry unique synthetic markers.

Objects remain in the versioned bucket under:

```text
raw/landing/mooyah/2026-09-30/<message-id-or-hash>.json[.gz]
raw/landing/<brand>/operational/<category>/received_date=2026-09-30/<hash>.json[.gz]
raw/landing/quarantine/anyconnector/checks/<reason>/brand=mooyah/2026-09-30/<id>.json[.gz]
raw/landing/quarantine/anyconnector/operational/<reason>/received_date=2026-09-30/<hash>.json[.gz]
```

The marker is not an automatic ETL exclusion. Retain the object manifests and
exclude these keys from future business ingestion. No objects were deleted.
Earlier runs also retained objects; their manifests are linked below.

## Scope and next step

This proves authenticated HTTP intake through API Gateway and the deployed receiver
Lambdas to S3, including failure handling and duplicate retries. It does not
establish real AnyConnector row-schema compatibility, source-system delivery,
downstream Bronze/Silver/analytics processing, maximum payload sizes, or
throughput capacity. Existing Dunn/Rusty checks receivers were not changed or
tested. The agreed 20 requests/second and burst capacity 40 remain unverified
configuration targets.

Send the [handoff](ANYCONNECTOR_HANDOFF.md) and share the partner key separately.
Review the first real deliveries to confirm actual client names and business
record formats; the local PDF examples do not establish their production aliases.

## Reproduce and earlier evidence

See [the explicit live-test command](README.md#repeat-the-ingestion-validation).
The runner requires `--run-live`; omit endpoint selectors to test all four.
Results and synthetic wire payloads go to a temporary directory. Signing
credentials and request headers are not persisted.

Earlier results used our HMAC requests; they did not establish compatibility
with the vendor's static-key contract or `CREDIT`. The new run above covers those
previous gaps. Historical evidence and retained-object manifests:

- [Initial operations success and checks route failure](e2e-results-2026-09-30.json).
- [Checks-only success](e2e-checks-results-2026-09-30.json), followed by an operations regression.
- [Both Mooyah routes passing together](e2e-mooyah-retest-2026-09-30.json).

- [Earlier full HMAC run](e2e-full-results-2026-09-30.json).
