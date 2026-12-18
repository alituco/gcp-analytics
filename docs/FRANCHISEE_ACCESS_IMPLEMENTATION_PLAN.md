# Franchisee and staff access implementation plan

Prepared November 15, 2026. Status: implementation plan for review, not authorization to deploy.

This document records the agreed policy, current implementation evidence, proposed design, validation gates, and rollout sequence. Application code, database schemas, Cognito settings, and live permissions were not changed while preparing this plan. The earlier, explicitly authorized disabling of yyang@galacapitalpartners.com remains in force. Disabling admin@dunn.com is reserved for the future authorized rollout.

## 1. Scope and agreed policy

Keep existing user IDs, historical-password migration, and Google/native identity bindings. Add explicit permissions around the existing authentication system. Do not switch identity providers or import role authority from browser state, email domains, or stale token claims.

| Role or profile   | Reporting scope and actions                                                                                    | People administration                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Platform Admin    | Explicit platform-wide administration                                                                          | Staff access, businesses, owners, memberships, module approvals, store assignments, and global account status |
| Corporate Viewer  | View and download assigned reports. Edit shared Dunn item groups and MOOYAH recipes with the relevant grants.         | None                                                                                                          |
| Franchisee Owner  | All approved stores and modules in their business; view/download only                                          | Add/remove business admins and viewers; manage viewers' assignments                                           |
| Franchisee Admin  | Same business-wide reporting scope as owner; view/download only                                                | Add/remove viewers and change viewers' assignments; cannot manage owners or other admins                      |
| Franchisee Viewer | Explicit stores or all current/future eligible stores; explicit modules or all current/future approved modules | None                                                                                                          |
| Custom Staff      | Explicit module permissions, with independent data scope                                                       | None unless an independently approved authority exists                                                        |

Multiple owners are allowed; only Platform Admin appoints/removes owners. Owners and business admins receive no business-data editing authority from their team-management role. An admin with a smaller store scope is not a separate franchisee role: business admins administer the whole business.

One person can have multiple business memberships. Reporting opens directly with all permitted stores together, using the existing brand selector rather than a workspace chooser. For each exact module/action/brand, resolve each grant independently, then combine and deduplicate its authorized store/date windows. Never combine module lists and store lists independently or promote a business role into account-wide management authority. Team management resolves authority for the target business; ownership in one business cannot grant management rights in another. A removed membership does not disable the person's other memberships. A globally inactive user is denied in every context and cannot be reactivated by an invitation or business administrator.

Corporate all-brand scope includes future brands, stores, and franchisees. Selected-brand staff scope includes future stores in those selected brands, not new brands. A new reporting module still requires GCP approval. Readiness is evaluated separately for every brand/module; granting a module does not publish it.

### Existing franchisees are the access boundary

Clarified November 16, 2026: every store already has a franchisee. Access administration must use those existing franchisee records and `stores.owner_franchisee_id`, without requiring a second business identity, store linking, or ownership initialization. The admin selects a franchisee and assigns or invites its people. Report availability is enabled once per brand, not separately for each franchisee. The UI calls these **Franchisees**. Creating a new franchisee belongs to the ordinary franchisee/store workflow, not a duplicate access-only creation form.

An internal `access_organizations` row may retain team settings and existing IDs, but it is a unique extension of the franchisee record. Create it atomically when an explicit grant is first saved, or when an actual dated transfer needs it; listing or selecting a franchisee must not create permissions or change data. A transfer alone never creates user memberships or module grants. Existing memberships, approvals, suspensions, and invitations retain their identifiers and behavior.

Current stores follow the assigned active franchisee automatically. A newly added store is available to its owners/admins and viewers with all-current-and-future stores, within approved modules; viewers with selected stores do not gain it automatically. Do not derive ownership from legacy visibility grants or inactive historical/unconfirmed placeholders. Current-owner scope must track the real store pointer, including during delayed export revalidation. Former-owner access still requires verified dated ownership periods; never infer those dates from a pointer change. Store transfers remain explicit dated ownership changes, separate from routine access setup.

### Platform Admin account switching

Platform Admins can search for and select another active account. The user explicitly approved allowing actions with the selected account's permissions on November 16, 2026. The selected account supplies the effective role, modules, stores, and team-management authority; the admin's own grants must never be added to them. Only the actual signed-in actor's current, explicit Platform Admin assignment permits switching. An ordinary viewer, franchisee owner/admin, or stale admin token cannot enable it.

The original admin login remains intact. Switching is specific to the browser tab, uses no target password, creates no target login session, and changes no identity-provider links. A persistent indicator identifies the selected account and provides Return to my account. Changing accounts clears reporting caches and discards requests from the previous selection. Inactive targets and revoked admin authority fail closed. Returning to the original account remains possible even when the target is unavailable.

Every acted application request rechecks the real actor and resolves the target's current permissions. Exports recheck both identities before delivery, and rate limits remain attached to the real actor. Audits retain the real admin, effective account, and safe operation metadata; failed audit persistence must not permit an unattributed action. Account-password, provider-link, onboarding, and other credential operations are unavailable while switching. Normal business actions remain subject to the target's usual authorization and validation.

### Approved modules

Franchisee MVP eligibility is limited to Daily Sales, Weekly Sales, Hourly Sales, and Dunn Hot/Cold Analysis. GCP enables each report once per brand. An enabled report is available to every current and future franchisee and store of that brand, subject to each person's own store and report permissions. No separate franchisee or store-level publication approval is required. Store and module selections are independent. No franchisee receives metrics outside its permitted stores, including peer benchmarks, global totals, rankings, denominators, comparisons, or exports. The Franchisee Dashboard module is excluded from franchisee MVP.

The corporate reporting preset contains:

| Module ID               | Display name / allowed use                                                             |
| ----------------------- | -------------------------------------------------------------------------------------- |
| daily-sales             | Daily Sales, read/download                                                             |
| weekly-sales            | Weekly Sales, read/download                                                            |
| hourly-sales            | Hourly Sales, read/download                                                            |
| dunn-hot-cold-analysis  | Dunn Hot/Cold Analysis, read/download                                                  |
| store-profiles          | Store Profiles, no profile or tag edits                                                |
| franchisee-score-card   | Franchisee Score Card, approved corporate comparisons                                  |
| rusty-plum-labor-report | Labor reporting where published, no administration                                     |
| royalty                 | Royalty & Ad Fund reporting, no rates or settings changes                              |
| ezcater-overview        | Sales, earnings, fees; no connection, import, or scheduling administration             |
| reciprofity-recipes     | Dunn Recipe Viewer (read only). MOOYAH Recipes includes editing and resolving flags.                                     |
| dunn-historical-checks  | Dunn QU Checks, including scoped receipt detail                                        |
| item-sales              | Dunn Item Sales, custom reports, CSV downloads, and shared group creation and editing  |
| cogs-items              | COGS Item Pricing and its necessary read dependencies, no sync administration          |

For MOOYAH, select the brand explicitly on a Corporate Viewer profile. Assign Daily Sales, Weekly Sales, Hourly Sales and Recipes individually. Each sales dashboard includes all of its reporting stores, including franchisees. All Brands and Custom Staff profiles do not grant these MOOYAH permissions. Franchisee memberships keep their own store and date limits.

Selecting Recipes grants access to the full MOOYAH catalog, including ingredient purchase prices and cost history across stores. These viewers can create, duplicate and edit recipes and resolve recipe flags. Recipe sales, product matching and iTrade imports require Platform Admin access.

Daily Reports and SiteZeus require Platform Admin access. Corporate viewers and custom staff cannot use either module, even if their profiles still contain an older grant.

Generic export navigation is not a blanket data grant: every export must resolve to an approved module/action/dataset. Unapproved APIs remain denied even when they use the same underlying sales tables. Copilot, LTO campaign/export administration, invoice administration, ingestion settings, Data Validation, and unpublished modules are not included in the corporate preset. The Franchisee Dashboard currently remains unpublished; it is not silently included when it becomes ready.

DBAC remains independent of restaurant permissions. Preserve public.dbac_access_grants: read or manage. Platform Admin's full platform authority must be implemented explicitly; no other role containing the word "admin" inherits DBAC management. John has read access; Elizabeth has manage access; the six brand-scoped viewers receive none. A DBAC-only account must not need restaurant-store grants to use DBAC.

### Brand-wide availability and simpler administration

Clarified November 16, 2026: enable Daily Sales for Dunn Brothers once and every Dunn franchisee can use it for its authorized stores. Brand availability does not grant access to other franchisees' stores, override a viewer's selected reports, publish unfinished modules, or change separate corporate/DBAC grants.

The primary Access screens are **Franchisees**, **People**, and **Brand modules**. Franchisee management starts with the team and one **Add person** action; existing-account assignment and email invitation are alternatives in that form. Store rosters and less common administrative controls are collapsed. Brand modules has a single availability matrix and save action. Per-franchisee module approval forms are removed.

Migration `0078_brand_module_availability.sql` initializes brand settings from the union of existing enabled, eligible, ready approvals for active franchisees with stores of the relevant brand. Previously unavailable/unapproved modules remain disabled. Old per-franchisee approval rows remain historical records, not an authorization input. Rerunning migration must not restore a report that an administrator has disabled. New stores and franchisees inherit current brand settings automatically; enabling future reports still requires an explicit brand-level action.

### Reviewed existing-account mapping

| Existing ID | Email                             | Target                                                                                            |
| ----------- | --------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1           | alialtaraif@gmail.com             | Platform Admin                                                                                    |
| 2           | aaltaraif@galacapitalpartners.com | Ormi Ploutou franchisee viewer, restricted to its assigned Rusty stores and permitted MVP modules |
| 3           | admin@dunn.com                    | Disable during the authorized rollout, not during planning                                        |
| 4           | jgregory@galacapitalpartners.com  | All-brand Corporate Viewer plus existing DBAC read                                                |
| 5           | yyang@galacapitalpartners.com     | Keep globally inactive; already disabled live                                                     |
| 6           | rdoshi@magservicesinc.com         | Rusty-only Corporate Viewer                                                                       |
| 7           | view@dunnbrothers.com             | Dunn-only Corporate Viewer                                                                        |
| 8           | banderson@dunnbrothers.com        | Dunn-only Corporate Viewer                                                                        |
| 9           | pgarofano@dunnbrothers.com        | Dunn-only Corporate Viewer                                                                        |
| 10          | ddrago@rustytaco.com              | Rusty-only Corporate Viewer                                                                       |
| 11          | mmeche@mooyah.com                 | Rusty-only Corporate Viewer, as explicitly confirmed; do not infer scope from its email domain    |
| 12          | emac@dunnbrothers.com             | Custom Staff: assigned Dunn reporting in the four MVP modules plus existing DBAC manage           |

Revalidate IDs/emails/current state immediately before generating a rollout diff. Do not automatically enroll a new account created after this snapshot. Do not restore inactive users from a stale mapping file. Exclude accounts scheduled for disablement from the new historical-authentication enrollment cohort, including IDs 3 and 5. Exact initial viewer selections belong in the reviewed backfill manifest. Brand-wide module availability is administered separately; eligibility alone is not a live grant, and account backfill must not change global availability.

## 2. Verified implementation baseline

Repository inspection after fetching prod/dev:

- Release base: origin/prod at 6ecb0f0; origin/dev at 78b21a7.
- Cognito worktree: ali/cognito-local-integration at 78874fd. Authentication changes and the successful historical-password/Google migration work are here, not deployed to production.
- Main worktree: older normalized-recipe branch at 0e9901a, with unrelated uncommitted TextQL/demo work. It also contains recipe-catalog/MOOYAH grant integration absent from the current release/auth branches. Do not merge the entire dirty worktree or overwrite that work.
- Current restaurant authorization derives from one users.franchisee_id, current store ownership, and franchisee-wide store grants. It does not represent individual multi-business memberships or historical ownership windows.
- Production middleware resolves active user/grants from the database on every protected request. Preserve this behavior. Inactivity already blocks new login and existing authenticated requests.
- Current analytics viewers receive store-tag editing; some recipes/item-group writes use analytics.read. Current admin role implicitly grants DBAC management. These are incompatible with the proposed role contract.
- The dbac_reporting hardcoded route/module allowlists exclude Hot/Cold. Replace them deliberately; do not remove the restriction and leave broad analytics.read in place.
- The database inspected during account review has current ownership associations but no reviewed ownership-period ledger. Repository migrations explicitly changed current ownership without proving acquisition dates. Neither group names nor created_at establish ownership history.
- SiteZeus currently imports its dataset into client JavaScript. A protected page alone does not protect that dataset.
- Current PR CI does not run the full auth suites. Real PostgreSQL auth suites require explicit isolated-database settings and otherwise skip. Production deploy on push to prod is automatic; workflow_dispatch is also available without a visible environment approval gate.

Relevant sources: [authorization](../gcp-backend/src/services/auth/authorization.service.ts), [middleware](../gcp-backend/src/middleware/requireAuth.ts), [store scope](../gcp-backend/src/repositories/stores.repo.ts), [module registry](../gcp-frontend/src/config/analyticsRegistry.ts), [Cognito design](COGNITO_AUTH.md), [PR CI](../.github/workflows/ci.yml), [deployment](../.github/workflows/deploy.yml).

## 3. Data model and authorization contract

Use additive migrations. Allocate migration numbers from the integrated release branch; do not assume numbers after 0073 are unoccupied. Final names can follow repository conventions, but the following responsibilities must remain separate.

| Proposed table / group                               | Responsibility                                                                                                                                                                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| access_organizations                                 | Real franchisee businesses, active status, revision, and an optional unique link to legacy franchisees.id. Classify synthetic staff groups explicitly rather than converting them into owners.                                       |
| organization_memberships                             | User, organization, owner/admin/viewer role, status, revision, audit timestamps; one effective membership per pair. Preserve users.id.                                                                                               |
| membership_policies                                  | Viewer store mode: selected or all_eligible; module mode: selected or all_approved. Owners/admins use business-wide modes.                                                                                                           |
| membership_store_selections                          | Stable internal store IDs for explicit selections. Never use bare external store numbers as global identity.                                                                                                                         |
| membership_module_selections                         | Stable selected module IDs, always intersected with brand-wide module availability and readiness.                                                                                                                                    |
| brand_module_settings + brand_module_approvals       | One global configuration revision and enabled brand/module pairs. Availability applies to all franchisees of a brand; individual viewer selections still narrow access.                                                              |
| staff_access_profiles + selected-brand/module grants | Corporate/custom staff; all-brand or selected-brand data policy; explicit module/action grants. Staff access does not depend on a fake franchisee association.                                                                       |
| platform_admin_assignments                           | Explicit platform authority separate from business roles.                                                                                                                                                                            |
| store_ownership_periods / current ownership state    | Business, stable store ID, verified ownership dates and evidence, current-owner state, revision. Enforce at most one current owner per store and nonoverlapping verified ownership periods. Unknown dates remain explicitly unknown. |
| access_invitations + onboarding transactions         | Hashed one-use invitation token, verified target email, server-owned role/scope proposal, issuer, expiry, status, browser-bound onboarding/identity binding state.                                                                   |
| access_audit_events                                  | Actor, context, target, approved changes, reasons and revisions; no passwords, tokens, client secrets, or password hashes.                                                                                                           |
| authorization_rollout_state                          | Explicit legacy / v2-enforced / blocked state per account, with a monotonic enforcement fence; context state can narrow this further but cannot bypass it.                                                                           |

Retain DBAC grants independently. Preserve any recipe-catalog-only grants when integrating that feature: catalog availability is not restaurant-sales authority, and existing literal admin/viewer checks must be adapted before renaming roles. No duplicate permission store should silently compete with the existing source of truth.

Keep brand/module readiness in a versioned server-consumable manifest initially, separate from database entitlement grants. The manifest defines stable IDs, allowed semantic actions, brand readiness, franchisee eligibility, data-scope type, and API-operation bindings. Generate or validate frontend metadata from the same manifest. A new manifest entry defaults to no account or brand-wide entitlement.

Resolve every protected operation as:

1. Validate authentication and global active state.
2. Resolve the account's current active grants for reporting; absent context headers use this account reporting mode. Invalid explicit context headers still deny access. For management, resolve the actual platform grant or role in the requested target business. Never take role, scopes, or owner status from the request.
3. Check semantic action and module grant, brand-wide publication where applicable, brand scope, and per-brand readiness.
4. Derive eligible stores and business-date windows independently for each qualifying grant. Combine overlapping windows per store, preserve ownership gaps, and then intersect requested filters. Store-option requests identify the report module so a picker cannot mix stores authorized for different reports.
5. Pass the resolved scope into the data adapter before aggregation.
6. Return UI-safe effective permissions and a scope revision; recheck authority before every mutation commit or artifact delivery.

Use separate DBAC/staff product authority for DBAC routes. A DBAC grant must neither require nor expand restaurant access. Platform privileges require an actual platform grant; business ownership or an aggregated reporting scope never creates them.

The scope object needs stable store IDs, brand identifiers, normalized half-open business-date windows, contributing grant/context IDs, authorization/ownership revisions, and a fingerprint. External store numbers must be translated within the authorized brand. An omitted store filter means all stores authorized for the exact report operation; an explicitly empty or invalid filter never widens access. Unsupported modules or scope adapters deny access for v2 contexts. Once an account is v2-enforced, every protected request must use the new authorization path: omitting a context, selecting an old context, or using an old JWT cannot restore legacy scope.

## 4. Historical store access

The agreed rule applies to store sales/approved analytics, not another legal entity's invoice documents, account ledger, recipients, payment details, or credentials.

- Current owner receives the store's entire available analytics history.
- Former owner receives only the union of its verified ownership periods.
- At transfer, the seller loses any earlier owners' history it could see while it was the current owner. Do not persist a permanent all-history grant.
- After reacquisition, the returning owner gets all history while current again. After another sale, only its own separate periods remain; intervening ownership gaps stay excluded.
- Viewer store selections narrow the resulting scope. Membership creation dates are not reporting start dates.
- Selling the last active store must not erase a former franchisee's authorized historical view. Show former stores as historical with their accessible period.

Use [start_business_date, end_business_date) boundaries in the store's established business calendar/timezone. A transfer transaction records an effective business date; it must not guess an intraday cutover from a wall-clock timestamp. Lock the store, close/open ownership records, update the current-owner compatibility pointer, audit, and invalidate scopes atomically. Late-arriving records are classified by business date, not ingestion date.

Current ownership can be recorded as confirmed while its acquisition date remains unknown, since a current owner's full-history access does not require that date. At a verified sale, revoke the seller's current-owner/all-history entitlement immediately even if the acquisition date is unresolved. Retain only confirmed ownership ranges and withhold unproven historical ranges until reviewed evidence is supplied. Never convert unknown into an unbounded past date, and never delay revocation waiting for historical paperwork. This is a rollout-data requirement, not a new business-policy decision.

Inventory all writers of stores.owner_franchisee_id, including importers and operational scripts. Route ownership changes through the transactional service or enforce a database consistency guard; an old direct-pointer update must not bypass the ledger and revision invalidation.

Apply date windows to every row source before calculating totals, percentages, ranks, previous-year comparisons, week/month summaries, and exports. Use normalized disjoint windows and EXISTS-style predicates to avoid double counting. PostgreSQL and Athena adapters must enforce equivalent bounds. If a pre-aggregated result spans both permitted and forbidden dates, recompute from sufficiently granular data or withhold it.

Cache keys and artifacts include context, effective stores/windows, and authorization/ownership revision. Reauthorize delayed export jobs, PDF downloads, saved report results, and any later delivery. A store transfer can contract history access even when the store remains visible.

## 5. Module/action implementation inventory

| Surface                 | Required implementation boundary                                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Four franchisee modules | Scope data, store options, totals, comparisons, previous periods, denominators and downloads. Do not include global/brand peer metrics inside otherwise approved pages.                                  |
| Store Profiles          | Separate profile/tag reads from both tag and full-profile writes. Remove automatic viewer tag-edit capability.                                                                                           |
| Franchisee Score Card   | Corporate-only in MVP; its current peer query uses all brand stores. Peer population must follow approved corporate scope.                                                                               |
| Labor                   | Identify report read/download operations semantically, including POST-based reads; exclude configuration and operations.                                                                                 |
| Royalty & Ad Fund       | Separate reporting from rates, accounting settings/administration, invoice generation, recipients and sends. Corporate approval is not access to the entire invoice-admin controller.                    |
| ezCater Overview        | Replace literal-admin gating with overview read plus approved store scope. Connection, import, reconciliation, scheduling and portal administration remain separate.                                     |
| Recipe Viewer           | Reads and tag/catalog/product-match writes must use different permissions. Preserve reviewed catalog-only grants without adding sales scope.                                                             |
| Dunn QU Checks          | Authorize search, summary, store options and individual receipt lookup independently.                                                                                                                    |
| Dunn Item Sales         | Corporate Viewers with Dunn Item Sales access can search items, run one-off reports, and create, copy and edit shared groups. Exports use authorized stores. Archiving and the audit log require platform access. |
| COGS Item Pricing       | Grant only required store-items, combo-item-receipts, receipt-details and store-option reads. Keep sync runs/settings and unrelated COGS administration denied.                                          |
| Daily Reports           | Restrict previews, downloads, report options, settings, recipients, manual sends, schedules and run history to Platform Admins.                                                           |
| SiteZeus                | Remove protected dataset from the client bundle/public static assets. Serve scoped data through an authorized API. Historical deployed assets need release/cache review before claiming confidentiality. |
| DBAC                    | Keep read/manage independently enforced; John read, Elizabeth manage, other listed viewers none. Adding Hot/Cold to Elizabeth must not remove the rest of her reporting restriction.                     |

Inventory every route and data-bearing asset before enforcement: shared /stores, both brand routers, /reports/daily-flash\*, export/PDF/CSV endpoints, receipt detail, Copilot query/session/history routes, saved artifacts, background jobs and email delivery. Do not infer authorization from GET/POST or whether a button is visible.

## 6. Invitations and Cognito onboarding

### Current AWS findings (read-only, November 15)

| Item               | Production finding                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool               | dashboard360-prod, us-west-2_gEYt69TxW; ESSENTIALS; estimated user count 0                                                                          |
| Signup             | AllowAdminCreateUserOnly=true; self-registration disabled                                                                                           |
| MFA                | Required; software-token enabled; no email-MFA configuration returned                                                                               |
| Triggers           | No production migration or pre-signup trigger configured                                                                                            |
| App clients        | One listed client, dashboard360-prod-web (2u1d1eoq1ek8bq4tcaj6f17fr); has a secret                                                                  |
| Native flows       | ALLOW_USER_SRP_AUTH only; existing preview uses password flow for historical migration                                                              |
| Client attributes  | Reads email/email_verified; writes email; required migration/Google-proof additions are absent                                                      |
| Google mapping     | email, email_verified and username; preview's custom:google_access_token proof mapping is absent                                                    |
| Named backend role | express-backend-ec2-role has one attached SecretsManager read policy, no inline policies, no Cognito administrator actions, no permissions boundary |

The operator could read the pool, clients, providers, MFA and named role policies. Listing instance profiles for that role was denied, so actual instance/profile binding was not independently established. Production configuration-write and migration-function deployment permissions were not proven with a mutating probe. Read permission does not establish write permission.

The test pool also disables self-registration today, but has email MFA, the historical-migration trigger, and Google proof mapping. Existing migration validation does not test a new-user invitation/signup flow.

### Proposed route without new backend administrator IAM permissions

Use an invitation-gated backend registration flow with the existing confidential Cognito app client. AWS documents SignUp and ConfirmSignUp as operations that do not use IAM authorization; a confidential client's secret protects its signup calls. This is a feasible design direction, not an end-to-end result already tested in our environment. [SignUp](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_SignUp.html), [ConfirmSignUp](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_ConfirmSignUp.html), [user-creation settings](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-admin-create-user-policy.html).

Before enabling signup, audit every client in the pool and retain secret-bearing, server-side API signup access. Pool self-registration is a real configuration change: do not enable it first and assume the frontend hides registration safely. The application accepts registration only for a valid invitation/enrollment. It must never trust arbitrary client-supplied roles, organization IDs, or email claims.

**A pool-level PreSignUp admission guard is a prerequisite, not an optional hardening step.** Cognito also exposes a managed-login signup route. Backend invitation checks and SecretHash alone have not been demonstrated to prevent direct hosted signup. Creating an unwanted native profile can preempt historical migration, which depends on the native username not already existing. [Managed-login endpoints](https://docs.aws.amazon.com/cognito/latest/developerguide/managed-login-endpoints.html), [trigger sources](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-working-with-lambda-triggers.html), [migration trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-migrate-user.html).

The guard validates the expected pool, app client, trigger source and a restricted database admission view. Native signup requires an unforgeable, short-lived server-issued enrollment proof bound to the exact email, pool, client and purpose, checked against an active server-approved record. Merely knowing an invited email or submitting an enrollment reference is insufficient. Use a signed assertion or equivalent verified proof; never trust ClientMetadata as authority or transmit the raw invitation token in it. The proof stays server-to-provider, is never logged, and grants no application membership by itself. Historical accounts with existing password/migration credentials must use migration, never ordinary SignUp. Any later native enrollment for a new Google-first account requires its own explicitly proven, nonhistorical enrollment path. Google first-profile creation is limited to approved active existing users or valid invitation enrollment; final callback provider-proof checks remain mandatory. Unknown clients/sources, global inactivity, lookup failure, expired enrollment, or conflicting identity fail closed. The trigger never assigns app roles, consumes memberships, auto-verifies email, or moves aliases.

For the enrollment proof, prefer a versioned, short-lived signed assertion: signing key only on the application server, verification key in the admission handler, with exact pool/client/email/enrollment/purpose binding and a strict algorithm allowlist. Do not share the session-encryption root key with the trigger. Always combine signature validation with current enrollment/eligibility state; a correctly signed but revoked or expired enrollment is denied.

The admission projection must include nonsecret reservation/inactivity/conflict information. It cannot reuse the existing migration-credentials view as an allowlist: that view intentionally omits inactive, completed, stale and ambiguous historical accounts. Give the admission handler only the narrow database access it needs. Do not log full Lambda events; historical migration events contain passwords.

Implement the guard as a separately tested handler, potentially in the reviewed migration deployment package with explicit event dispatch and narrowly scoped read-only admission views. Reusing a Lambda or invocation grant is not assumed safe without inspecting its exact pool/client restrictions and supported sources. This adds a Cognito trigger/configuration prerequisite, not Cognito administrator permissions on the web server. Prove direct API and managed-login signup denials in isolation before enabling production self-registration.

The new flow:

1. Authorized GCP/owner/admin creates an invitation with server-owned role/scope. Any email domain is allowed. Store a token hash, not the raw secret. Proposed defaults: 7-day expiry, one use, cancellable/reissuable, rate-limited delivery. A link preview/GET does not accept an invitation.
2. The recipient opens the invite. Existing accounts sign in; new accounts create a password and verify the emailed code. The invitation/password setup page has no Google button. Normal Google sign-in automatically links an existing active, unambiguous local account after current Google mailbox-ownership proof, preserving that account and its access. Bind onboarding/OAuth state to the invitation and browser; exclude invitation tokens from logs, analytics, referrers and cacheable responses.
3. Existing local users sign in to their existing account. Google login does not require a pre-linked identity or manually prepared historical cohort. When a historical password exists, establish any missing cohort atomically before Google cutover so the old password continues to migrate; never replace stale/completed provenance. A null password remains null. Do not create a second native profile for a historical account or bypass its old-password migration. New native registrations are admitted through a separate server-owned enrollment, not cognito_migration_accounts.
4. For a genuinely new native registration, validate the invite before SignUp; send only allowed attributes and compute SecretHash on the server. Record the returned subject and enrollment state. Do not store/log the password. Confirmation verifies the code; never force alias takeover or mark email verified merely because an administrator supplied it.
5. Complete normal native authentication and email MFA, validating issuer, client, subject, fresh authentication and verified matching email. Preserve the existing narrowly scoped post-MFA email-verification refresh behavior. Google acceptance retains the existing provider-proof checks.
6. In one database transaction, recheck global active state, current inviter authority, organization status, invitation state and current approved grants. Require or atomically establish the account-wide v2 enforcement fence before activating the membership/session. For an existing legacy user, an approved translation of their other access must already be available; do not silently discard it or leave a legacy bypass. Bind the proven identity, create/reuse the user and membership, consume the invitation, and audit. No grant is activated merely by receiving a registration code or possessing a Cognito profile.
7. Multiple invitations for the same normalized email reuse one account. Identity subjects cannot move between users. Do not equate plus-address aliases or infer ownership from an email domain. Existing membership changes use the authorized management path rather than letting a stale invite overwrite permissions.

Revoking/reissuing an invitation, suspending a user, removing the inviter's authority, or removing organization approval must be checked again at acceptance. A rolled-back/failed enrollment cannot leave partial membership access. Ambiguous remote signup results, username collisions, and identity conflicts fail closed and use a controlled recovery/reconciliation path; they must not reset an existing user's password or steal an alias.

Isolated proof is required for password-first and Google-first new invitees, existing historical accounts invited to another business, and later linking of a second sign-in method. Prefer the returned signup subject bound to an enrollment transaction; any recovery path must prove identity rather than falling back to email-only linking.

Production prerequisites remain: the signup admission guard installed and verified before self-registration is enabled, email MFA configuration matching the agreed experience, required native client flow, existing migration/Google-proof schema and mappings, production-specific historical migration deployment, narrowly scoped invocation authorization, and verified email delivery/Google publication readiness. No authenticator-app rollout, forced first-login password reset, or custom forgot-password feature is included. Do not grant the web server AdminCreateUser/AdminSetUserPassword as an undocumented shortcut.

Public Signup/ConfirmSignUp avoids new runtime Cognito administrator IAM permissions; it does not prove the operator can perform every one-time production configuration/deployment action. Resolve denied required operations before committing to production, without assuming additional IAM access will be granted.

## 7. UI and API work

Proposed UI:

- Platform Access Administration: users, staff preset/scope, explicit DBAC No access/View/Manage, existing franchisees, owners, brand-wide module availability, automatic current-store rosters, dated store transfers/history, invitations, disabled status and audit. No separate business creation or store-linking step.
- Franchisee Manage Team: owner sees admins/viewers; admin manages viewers only. Owner/admin cannot globally disable a person or change another business. Invitations show Pending/Accepted/Expired/Revoked without exposing secrets.
- Viewer access editor: selected stores or all current/future eligible stores; selected modules or all current/future approved modules. Display brand availability and effective inherited limits.
- Direct dashboard entry: retain the existing brand selector and show the reports/stores permitted for that brand, including stores across multiple approved businesses. Remove the mandatory workspace page and global workspace selector. Clear obsolete context selections/caches. Manage Team selects a target business only when needed; it does not change reporting access.
- Invite acceptance: verified target identity, new/existing account handling, no administrative implementation details in the user flow.
- Effective-access preview: show a readable summary of the proposed permissions before saving. Previewing another profile must not create an impersonated session or silently alter permissions.

Proposed API responsibilities: list effective contexts/access; GCP business/staff administration; owner/admin member and invite management; invitation inspection/enrollment/acceptance; and module data operations. Exact URLs should follow repository conventions. Every endpoint maps to the manifest's semantic action and revalidates actor context. A frontend allowlist is presentation only.

Business membership changes must serialize against actor/target revisions. Owner/admin role changes, self-promotion attempts, cross-business targets, and out-of-ceiling grants fail. Routine team management cannot remove the final owner; GCP retains explicit ownership/suspension administration.

## 8. Implementation sequence and acceptance gates

Each unit should be a reviewable PR; split further when needed. Do not bundle the entire rollout into one large unreviewable change.

| Unit                                      | Work                                                                                                                                                                     | Exit evidence                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Clean integration baseline             | Start a clean branch from current release; integrate reviewed Cognito commits; intentionally reconcile intended recipe/catalog additions separately from dirty main work | Auth regression suite, branch/file diff, no unrelated files                                                                                                             |
| 1. Manifest and additive schema           | Define semantic module actions/readiness and new business/staff/membership/history tables; add the compatibility enforcement fence and dry-run mapping tool              | Schema constraints, empty-denies tests, immutable ID/grant checks, reviewed mapping output                                                                              |
| 2. Resolver and dated data adapters       | Validate context, module/action, scope and business-date windows; enforce the four franchisee modules and all denied alternate routes                                    | Exact-row/aggregate PostgreSQL and Athena fixture checks; no cross-business deltas                                                                                      |
| 3. Corporate read-only boundaries         | Split approved corporate reads from writes/admin, SiteZeus delivery, scoped Item Sales exports and shared group editing, Elizabeth Hot/Cold, independent DBAC            | HTTP read success and direct mutation/side-route denial matrix                                                                                                          |
| 4. Invitation/authentication proof        | Implement invitation-bound enrollment, pool-level signup admission and provider flows in an isolated environment; reconcile signup/MFA/client prerequisites              | Real Google/native/email-code tests with controlled users; direct API/hosted signup denied without admission; no historical-password preemption, regression or takeover |
| 5. Management and reporting UI            | Platform administration, business-specific Manage Team, direct dashboard entry, brand selection, viewer scopes and invitation status                                     | Browser tests for each actor, combined reporting, module-specific store pickers, wrong-account invites and stale responses                                              |
| 6. Backfill rehearsal and release package | Classify legacy groups, reviewed account/module/store mapping, evidence-backed ownership data, dry-run/apply tooling with exact target guards                            | Before/after access diff, revocation preservation, migration rerun safety, pilot/rollback checklist                                                                     |

Work on authorization and management UI can continue while isolated signup proof is developed, but no new-user rollout passes without that proof. No test may reuse a production-owner database URL or send uncontrolled invitation emails. Existing human preview accounts/credentials must not be reset as test fixtures.

## 9. Validation matrix

Create synthetic fixtures with two businesses in the same brand, another brand sharing an external store number, multiple memberships with different roles, corporate/custom users, separate DBAC grants, inactive/transferred stores, and globally inactive users. Make store/date values distinctive so an unauthorized contribution to an aggregate is detectable.

| Area                | Required assertions                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account reporting   | Missing header resolves current account grants; forged/stale explicit context denied; Daily Sales in A cannot authorize Daily Sales in B where only Weekly is granted; owner in A cannot manage B; overlapping store windows do not double-count data                                                                                                                          |
| Delegation          | Platform-only owner appointment; owner manages admins/viewers; admin only viewers; role changes and issuer-demotion races are checked at commit                                                                                                                                                                                                                                |
| Dynamic grants      | Explicit selections stay fixed; all-current/future follows only approved organization/brand scope; removal takes effect; empty never means all                                                                                                                                                                                                                                 |
| Isolation           | Exact authorized records and every total, denominator, comparison, rank, prior period and export; changing another business's fixtures cannot change franchisee responses                                                                                                                                                                                                      |
| Direct API bypasses | Hidden/unapproved module APIs, receipt detail, PDFs, CSVs, Copilot/history, static assets, unauthorized group changes, settings, sends, schedules and refresh/admin operations denied                                                                                                                                                                                          |
| Corporate read-only | Approved reads and Dunn Item Sales group creation and editing succeed. Other corporate writes are denied, including group archival.                                                                                                                                                                                                                                            |
| DBAC                | None/read/manage independent of restaurant role and scope; no org-admin inheritance; Elizabeth manages DBAC without managing restaurants                                                                                                                                                                                                                                       |
| Transfers           | A-to-B-to-C, reacquisition, boundary dates, partial weeks, prior-year comparisons, late corrections, retired stores, last-store sale; seller loses prior all-history privilege                                                                                                                                                                                                 |
| Invitations         | Correct verified email, wrong account, plus aliases, collisions, replay, expiry, revoke/reissue, simultaneous acceptance, multiple organizations, actor demotion and global disable; a legacy account accepting its first v2 invite cannot recover broader access through old cookies or omitted context                                                                       |
| Authentication      | Existing Google/native mapping and old password remain valid as agreed; direct/hosted signup for historical, uninvited, globally disabled or ambiguous accounts is denied; an invited email without enrollment proof is denied; unknown clients cannot bypass admission; Google-first native enrollment has distinct proven state; stale email-verification fix remains narrow |
| Revocation/caches   | Existing legacy/Cognito session after role/module/store/member/global removal; context and ownership revisions invalidate caches and artifact access                                                                                                                                                                                                                           |
| Rollback            | No restoration of disabled accounts, consumed invites, old credentials, revoked grants, or broader legacy scope                                                                                                                                                                                                                                                                |

Add required PR and deploy authorization/auth jobs. Real database integration must run against an isolated Postgres service or exact allowlisted test branch and fail CI if skipped. Preserve the current guards: AUTH_INTEGRATION_DATABASE_URL, AUTH_INTEGRATION_DATABASE_HOST, and AUTH_INTEGRATION_ALLOW_WRITES=cognito-test. Do not treat mock controller tests or green existing CI as proof of SQL isolation.

Account-switching acceptance also covers legacy and v2 targets, both supported actor session types, denied ordinary users, active-account search, target-only writes, real-actor audit attribution, per-tab isolation, stale responses, unavailable targets, bounded exit after a failed request, and revocation while an export is being generated. Explicit Next API proxies must retain the target header and private cache policy. Credential operations must require exit. The original admin and target sessions must remain unchanged by switching.

Existing auth validation is a regression baseline, not evidence the new model passes. Run targeted checks after each unit, then the full required integration/browser matrix at release-candidate time; repeat only after relevant changes or failures.

## 10. Future production rollout and rollback

No production action is authorized by this plan. Merging/pushing to prod or manually dispatching its workflow can deploy both applications; do not use that workflow to test the feature branch.

Prepare before requesting rollout approval:

1. Exact application image/commit IDs, additive schema changes, pool/client diffs, mapping/evidence manifest, expected access changes, test results and compatibility rollback build.
2. Recheck production state, including YY's inactivity, explicit DBAC grants, normalized-email collisions and any accounts added since the reviewed mapping. Resolve unknown ownership periods without inventing dates.
3. Establish new-user provisioning, email-MFA delivery, Google publication and historical migration readiness in isolation. Confirm required operator actions can be performed under existing permissions; do not silently substitute broader credentials or roles.

Only after separate, explicit production authorization, execute:

1. Deploy a compatibility-capable backend and additive schema before activating any v2 account; every serving instance must enforce the account-wide fence. No legacy/no-context entry point may bypass it. Keep enrollment/delegation disabled until mappings and tests pass.
   Every serving backend must also enforce the account-switching header before publishing its frontend control. An older backend that ignores the target header is not a compatible rollback build.
2. Apply the reviewed mapping and approved ownership records with dry-run/exact-host/pool guards, transactional writes and audit. Preserve IDs, credentials, identity subjects, migration cohort state and current revocations. Complete the reviewed legacy-account translations before enabling self-service business invitations to those accounts.
3. Validate a named, nonadmin pilot for both brands, combined multi-business reporting, direct API denials, approved downloads, DBAC exceptions and both login methods. Use controlled recipients; invitations are not bulk-sent as a migration side effect.
4. Verify the named replacement Platform Admin access, then disable admin@dunn.com as authorized for rollout. Never reactivate YY. Expand only after the pilot's exact access diff and operational checks pass.

Rollback first disables new invitation/delegation and affected contexts as necessary. Keep the pool-level signup admission guard active. If it must be removed or rolled back incompatibly, disable pool self-registration first; disabling application signup endpoints alone does not close hosted signup. Keep additive tables, historical ownership records, identities, enrollment consumption, auth cutoffs, global disables and audit. Roll back only to a build that understands the new constraints. Missing membership/table/query failure must never fall back to users.franchisee_id. Returning to an unrestricted older build is not a supported rollback: context/v2 flags cannot constrain code that ignores them. If no compatible build is available, use an explicitly verified access-denial/maintenance mechanism while repairing the compatible build, preserving revocations. Do not restore an old database snapshot. Re-run existing-session, no-context and new-login denial checks after rollback.

## 11. Inputs still needed for execution, not new policy questions

- A fresh isolated test environment and controlled recipients for new-user signup/Google/email-code validation.
- Evidence-backed ownership dates where former-owner history will be enabled; an explicit reviewed handling of historical/unconfirmed placeholder groups.
- Exact initial organization approvals/viewer selections, pilot businesses and owner emails, gathered through the planned administrative workflow rather than inferred from email domains.
- Production configuration and migration-deployment permissions verified when preparing concrete, authorized changes; actual runtime instance-profile binding was not established by the read-only IAM checks.
- Independent production rollout authorization after review of concrete changes and validation evidence.

The role and access policy is settled. The items above are implementation/data prerequisites. No further role-design questionnaire is required to begin isolated implementation after the plan is accepted.
