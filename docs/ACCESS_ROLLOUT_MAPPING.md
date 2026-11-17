# Reviewed access rollout package

This package prepares an explicit account translation and an evidence-backed ownership ledger. It does not merge code, deploy services, change Cognito, create accounts, enroll migration credentials, or send invitations. Production execution requires the separately authorized release.

The implementation is in `gcp-backend/src/services/accessV2/backfill.ts`, its strict input contract in `backfillInput.ts`, and the operator CLI in `gcp-backend/src/scripts/backfill_access.ts`. The reviewed decisions remain in [the implementation plan](FRANCHISEE_ACCESS_IMPLEMENTATION_PLAN.md). [The example manifest](ACCESS_ROLLOUT_MAPPING.example.json) deliberately contains unresolved nulls and cannot be applied.

## Existing-account translation

| ID  | Exact expected email              | Target                                                                                                   |
| --- | --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | alialtaraif@gmail.com             | Explicit Platform Admin                                                                                  |
| 2   | aaltaraif@galacapitalpartners.com | Ormi Ploutou viewer; Rusty store IDs 8, 9, 10, 11 and Daily/Weekly/Hourly Sales                          |
| 3   | admin@dunn.com                    | Globally disable and block v2 during the authorized rollout                                              |
| 4   | jgregory@galacapitalpartners.com  | All-brand Corporate Viewer; preserve existing DBAC read                                                  |
| 5   | yyang@galacapitalpartners.com     | Keep globally inactive and block v2                                                                      |
| 6   | rdoshi@magservicesinc.com         | Rusty-only Corporate Viewer                                                                              |
| 7   | view@dunnbrothers.com             | Dunn-only Corporate Viewer                                                                               |
| 8   | banderson@dunnbrothers.com        | Dunn-only Corporate Viewer                                                                               |
| 9   | pgarofano@dunnbrothers.com        | Dunn-only Corporate Viewer                                                                               |
| 10  | ddrago@rustytaco.com              | Rusty-only Corporate Viewer                                                                              |
| 11  | mmeche@mooyah.com                 | Rusty-only Corporate Viewer; the email domain does not establish data scope                              |
| 12  | emac@dunnbrothers.com             | Dunn custom staff: Daily Sales, Weekly Sales, Hourly Sales, Dunn Hot/Cold; preserve existing DBAC manage |

Corporate viewers can read and export from the fourteen modules listed in the example when those modules are ready for their brand. SiteZeus requires Platform Admin access. Future modules require explicit approval. The preset excludes standalone Export Data and restaurant editing. DBAC has its own grants. The tool preserves `dbac_access_grants` and stops the rollout if the current level differs from the reviewed level. Any change to DBAC access requires separate review.

The read-only production inspection on 2026-11-15 confirmed these twelve IDs/emails, with ID 5 inactive and the other eleven active. `authorization_version` was not yet present, so post-migration revisions and source-facts digests are still unresolved. Revalidate every field immediately before producing a review. Do not replace an unexpected inactive state with `true`. Non-disabled targets cannot reactivate an inactive account. Unknown active accounts abort initial rollout, even if the twelve rows above still match.

The same inspection classified the existing groups and current ownership below. Visibility counts are descriptive evidence, not ownership grants.

| Legacy group | Exact name                        | Classification            | Owned / visible stores |
| ------------ | --------------------------------- | ------------------------- | ---------------------- |
| 1            | gcp                               | Corporate scope container | 0 / 89                 |
| 56           | GCP Rusty Viewers                 | Corporate scope container | 0 / 36                 |
| 62           | Ormi Ploutou, LLC                 | Active business           | 4 / 4                  |
| 63           | GCP Multi-Brand Viewer - jgregory | Corporate scope container | 0 / 89                 |
| 64           | GCP Dunn Viewers                  | Corporate scope container | 0 / 53                 |

The authoritative current legacy ownership pointer `stores.owner_franchisee_id = 62` identifies stable store IDs **8** (Rusty **3770**, Denton), **9** (**3826**, Hurst), **10** (**3769**, Preston Hollow) and **11** (**3830**, Ridglea). Their new current-owner rows retain unknown acquisition dates. No former ownership history has been inferred. The initial translation saves Ormi’s three selected Rusty reports. Each report becomes accessible only when enabled for Rusty in Brand modules. Both initial and incremental translation preserve the existing brand switches and historical per-franchisee approval records.

## Evidence that must be supplied

- Pin the exact database host, port, database, database user, Cognito pool ID and issuer. The URL, manifest, independent CLI flags, pool configuration and server database identity must agree. The tool checks existing identity/cohort issuers against that pool. This is not an AWS configuration check; confirm the deployed pool/client and trigger separately.
- Classify every referenced legacy group explicitly using its exact ID, name and source-facts digest. Use `business` for a confirmed franchisee being onboarded and `corporate_scope` for corporate visibility groups. Use `deferred` for a group awaiting onboarding or ownership review. Deferral requires zero assigned accounts and zero existing access organizations. Every visibility grant, including expired grants, must refer to a store whose current source owner is that group. Leave its organization ID and name null, its approvals empty, and its stores out of the ownership ledger. The source status, store pointers and visibility records are preserved.
- For every new business, choose its reviewed organization UUID, display name, per-brand MVP approvals, and legacy business association. Existing organizations or authority records are conflicts, not records to overwrite.
- For every ownership row, supply a stable internal store ID, expected brand/store key/current compatibility owner/ownership revision, organization UUID and a concrete evidence reference. Store numbers alone are not global identifiers. A verified current owner may have an explicitly unknown acquisition date (`startDate: null`); its current-owner analytics rule is full history. Exactly one verified current owner is required for each initialized store. Any compatibility-owner pointer correction must be part of that explicit evidence-backed plan.
- Former ownership requires both exact dates in `[startDate, endDateExclusive)` form. Unknown former dates are withheld: omit that unproven interval and do not assign its historical data. Known intervals cannot overlap. Include the verified current owner when initializing historical evidence for a store.
- Supply new reviewed organization/membership/profile/ledger UUIDs and explicit viewer selections. Ormi's confirmed legacy group, stores, current ownership evidence and three Rusty module selections are filled in; post-migration source facts and new authority UUIDs remain unresolved. Owner/admin membership targets additionally require `authorityEvidence`. No owner identity or transfer date is inferred from an account's visibility or creation timestamp.

The tool preserves IDs, password state, identity subjects, migration cohort rows, session state and existing revocations. It computes one opaque source-facts digest per account in PostgreSQL; raw credential/session columns are not returned. An unexpected nonempty `recipe_catalog.access_grants` source for an active user blocks translation until that custom entitlement has an approved implementation; merely retaining a grant row while making it inaccessible is not considered preservation.

## Dry run and exact reviewed apply

The CLI intentionally does not load application `.env` files or fall back to `DATABASE_URL`. Supply `ACCESS_BACKFILL_DATABASE_URL` through the approved operator environment. URL query options are rejected; remote connections use certificate-verified TLS. Local rehearsal additionally requires the same loopback/database-name/write guards as the access integration tests.

Create a private review directory (mode `0700`). All output files are new files opened with mode `0600`; existing files are never overwritten. The CLI reserves its output before connecting, so an invalid output path cannot cause a successful mutation with an avoidable missing receipt.

Run the commands below from `gcp-backend`. After filling only the manifest's exact target fields, inspect current source facts:

```sh
node --import tsx src/scripts/backfill_access.ts \
  --manifest "$REVIEW_MANIFEST" --out "$PRIVATE_REVIEW_DIR/source.json" \
  --expected-host "$REVIEWED_DB_HOST" --expected-port "$REVIEWED_DB_PORT" \
  --expected-database "$REVIEWED_DB_NAME" --expected-user "$REVIEWED_DB_USER" \
  --expected-pool-id "$REVIEWED_COGNITO_POOL" --expected-issuer "$REVIEWED_COGNITO_ISSUER" \
  --inspect
```

Complete the account/group/store facts and evidence in the manifest. Run the same command with a new output filename and without `--inspect`. This is the default dry run: a repeatable-read, read-only transaction returns the before snapshot, proposed account/organization/ownership changes and a `reviewHash`. It creates no grants, sentinels, audit records or accounts.

Review that whole artifact, including expected DBAC levels, all active accounts, classified visibility containers, explicit module actions and ownership dates. Copy its exact hash only after that review. To apply the reviewed plan, use the same exact-target flags and manifest, a new output filename, and append:

```sh
--apply "$REVIEW_HASH"
```

Apply takes the shared access-management advisory lock, locks the relevant source/authority tables, recomputes current facts and the permission-manifest digest, and compares the exact reviewed hash. The writes and an immutable audit receipt commit in one write-locked transaction. Apply uses READ COMMITTED so its authoritative snapshot sees any source change committed while it waited for locks; all relevant source/authority locks are held before that snapshot. Constraints are checked before the audit is committed. A changed source, policy, target, review hash, credential/cohort state or ownership fact aborts; nothing silently refreshes the review or retries against a new state. Ordinary session creation, refresh and logout do not invalidate that review. A separate protected-state digest, checked before and after the writes while the tables are locked, ensures every current session and revocation remains unchanged.

An unchanged repeat of the exact applied manifest and original hash returns `already_applied` without writes. Later authority changes or revocations cause a conflict rather than regranting access. The deliberately conservative receipt fingerprints the full authority state, so unrelated authority changes can also require review. In-flight competing applies commit at most once; a competing transaction can report a lock/conflict failure. Inspect the existing receipt before any retry. If a filesystem failure occurs after commit, the CLI explicitly reports `APPLY_COMMITTED_RECEIPT_WRITE_FAILED` with the committed result, rather than implying the database was unchanged.

## Completing an existing partial rollout

The application now requires V2 authorization by default. A legacy account receives
`ACCESS_MIGRATION_REQUIRED` before legacy grants are read, for both direct requests
and account switching. Only the exact setting `ACCESS_REQUIRE_V2=false` allows
legacy compatibility. Reserve that exception for isolated compatibility tests;
the Cognito staging launcher always forces the strict setting.

For a database containing both old and new accounts, use `mode: "incremental"`
with the same inspect, dry-run and exact-hash apply workflow. Include every active
legacy account in the reviewed mapping and any explicitly disabled legacy
accounts. Exclude accounts already using V2. The operator must be an active V2
Platform Admin. Unknown active legacy accounts, changed source facts, existing
authority on a legacy target, or attempts to remap a V2 account stop the apply.

Classify the legacy groups referenced by those accounts. Existing franchisee
bridges may only be reused with their exact reviewed ID, source, name and active
status. Keep `ownership: []`: this mode cannot create ownership history or change
store owners. Current store assignments supply current-owner scope, and existing
dated evidence is required for historical former-owner scope.

Selected reports can be retained while their brand switches are off. They remain
inaccessible until enabled through Brand modules; migration never enables those
switches. The transaction checks that other V2 accounts, existing grants,
ownership, brand settings, invitations, enrollment, credentials and sessions are
preserved. A blocked or revoked account cannot be restored by replaying the plan.

The authorized staging database completed this incremental mapping on November
16, 2026. IDs 2–12 were translated; existing V2 accounts were preserved. The
post-apply check found zero active legacy accounts, the exact Ormi store/report
selections, unchanged Dunn access, unchanged brand switches, and the approved
account disables. Credentials, identities, sessions, invitations and ownership
were preserved. Production has not been changed by this operation.

## Blocked rollback

Never downgrade `users.authorization_version`, delete an enforced rollout row, or restore legacy authorization as a rollback. The database sentinel prevents that downgrade.

For a pilot that must be stopped, inspect current facts and create a new reviewed manifest with `mode: "block"`, only the already-v2 accounts to block, `target: {"kind":"block"}` for each, and empty `groups`/`ownership`. Use current expected facts and an active authorized operator. Dry-run and apply its new exact hash through the same workflow. This preserves all grants, ownership, credentials and active/inactive flags while changing only the selected rollout states to `blocked`. It does not reopen access later automatically. The original initial manifest cannot undo that block by being rerun.

## Release and pilot checks

1. Pin the integrated release commit and passing CI artifacts. Preserve the chosen production baseline; do not copy unrelated worktree changes or infer normalized-recipe availability from a different branch. The current deployment workflow runs on a push to `prod`; merging there is a deployment action, separate from this package.
2. Verify additive migrations 0070–0078, exact production authentication configuration, independent DBAC permissions, restrictive provider admission and reviewed source mappings. Exclude IDs 3 and 5 from any **new** historical-auth cohort enrollment; this tool leaves existing cohort rows intact and inactivity prevents their use.
3. Use a clean frontend artifact. SiteZeus records now come from an authorized backend API; remove retained old public build artifacts/CDN copies that contained the former bundle. New source scans cannot retract a previously published bundle.
4. Apply only an approved dry-run hash and confirm there are zero active legacy accounts before releasing access. Validate named nonadmin pilots for both brands, direct denied APIs, combined reporting with module-specific store scopes, scoped CSV/PDF downloads, read-only UI, DBAC read/manage distinctions, both login methods, and current/former ownership boundaries. No invitation email or bulk account creation is a backfill side effect.
5. Keep the reviewed before/after artifact and audit ID. Use blocked rollback if a pilot fails. The factual mapping above comes from read-only production inspection; post-migration hashes/revisions and the final release target have not been reviewed, so the example remains intentionally incomplete.

## Rehearsal verification

The backfill suites use only a disposable child of `ACCESS_TEST_DATABASE_URL` with explicit loopback/write guards. They verify dry-run nonmutation, no credential material in output, exact apply, same-ID/credential/subject/cohort/revocation preservation, no corporate-container ownership, unknown-current versus former-date behavior, stale facts/hash/host rejection, unmapped active users, missing ownership, unsupported custom grants, atomic late-failure rollback, concurrent at-most-once application, unchanged idempotency, revocation conflicts and monotonic blocked rollback. CLI tests verify explicit target flags and private/non-overwriting output before any connection.
