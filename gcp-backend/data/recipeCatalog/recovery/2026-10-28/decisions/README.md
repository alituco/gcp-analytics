# Saved MOOYAH decisions — October 28, 2026

This archive preserves the available saved local decision records before staging expires. Files under `raw/` retain their original bytes, including CSV BOMs, quotes, multiline notes and line endings. No archived file is automatically applied to the application or database.

[manifest.json](manifest.json) records the SHA-256, byte size, original source paths, classification and CSV decision counts for each preserved file. Identical original/download/scratch copies share one archived file and list every source path. [SHA256SUMS](SHA256SUMS) is a second, simple checksum index. Historical absolute source paths identify where a record came from; they are not required to read this archive.

## What is authoritative

Current execution comes from the [versioned runtime rules](../../../../../src/services/recipeCatalog/rules/) and the separately preserved [database recovery records](../database/). In particular:

- [Specific Ops answers](../../../../../src/services/recipeCatalog/rules/recipes/opsRecipeConfirmations.v1.json) apply only to the named portion, yield, product or pack. They do not approve an entire recipe or its prices.
- [Purchase conversions](../../../../../src/services/recipeCatalog/rules/purchases/approvedPurchaseConversions.v1.json), recipe portion rules and the [current drink policy](../../../../../src/services/recipeCatalog/rules/drinks/tractorServingEstimate.v1.json) preserve the executable math and scope guards.
- Saved product-match decisions and history, accepted POS mappings and other persisted application state belong to the database recovery extract. A local review export is evidence of a saved review, not a substitute for that state.

The manifest also fingerprints the current repository rule files, archived policy JSON and historical identity-review source. Those files remain versioned in their normal locations instead of being duplicated here. The repository commit identifies their exact versions.

## Decision index

| Records | Saved evidence | Authority and limits |
| --- | --- | --- |
| Original Ops answers | [Eight-answer source CSV](<raw/operations/mooyah_ops_questions - mooyah_top_30_questions.csv.csv>) | Eight nonblank answers: Kids Fries 2 oz raw potato; Mushroom Swiss and Best Quesonario onion strings 1 oz each; Personal Chips 7 oz raw potato; onion-string prep 19 portions; Farmers Punch batch 2.375 gal; exact Sysco pickle pail 22 lb drained; Low Cal 1/3 lettuce head. Runtime rules define the bounded application. |
| Current assumptions review | [Revision (3)](<raw/assumption-reviews/mooyah_assumptions_reviewed(3).csv>) | 2,054 rows: **793 Keep, 104 Ask Ops, 1,157 Not reviewed**. Preserve the wording and notes exactly. Keep is not blanket Ops approval; comments such as “Ops approved” remain the original reviewer's note unless backed by a specific answer/rule. |
| Earlier assumptions review | [Revision (2)](<raw/assumption-reviews/mooyah_assumptions_reviewed(2).csv>) | 2,041 rows: 269 Keep, 19 Ask Ops, 1,753 Not reviewed. All 288 reviewed rows and their notes remain unchanged in revision (3); retain this original for chronology. |
| Latest saved SKU identity review | [98-good-match CSV](<raw/sku-reviews/mooyah_sku_matches_reviewed(1).csv>), [normalized import input](raw/sku-reviews/review_input.json) | 269 rows: **98 Good match, 171 Not reviewed**. Source SHA is `f061c9a852bf00058ae83601f00ffd7097f1bd5e7fd11ac954aab7bc0056e88d`. Original Download and imported scratch copy are byte-identical. The staging database extract establishes what was actually saved; untouched rows must stay untouched. |
| Earlier SKU review | [One-good-match CSV](raw/sku-reviews/mooyah_sku_matches_reviewed.csv) | One Good match and 268 Not reviewed. Historical export; it must not overwrite the later saved review set. |
| Original local decision ledger | [local_recipe_confirmations.json](raw/local-decision-ledger/local_recipe_confirmations.json), [related CSV evidence](raw/local-decision-ledger/), [backups](raw/local-decision-ledger/backups/) | Preserves user-accepted quantities, portions, product identity/equivalence decisions, dated-price scope, inherited recipe/prep decisions, patty-count estimates, conversions, evidence and original acceptance timestamps. This includes decisions not represented by a single current runtime rule. Pending Ops approval stays pending. Earlier backups retain superseded choices and the original product-description review (46 same, zero different); that review had its own identity-only scope. |
| Applied estimate provenance | [October 22 evidence](raw/accepted-estimates/) | Researched density, usable-pack, shake-prep and supplier-link assumptions plus their source/evidence notes. Historical application records do not turn assumptions into measured facts or universal substitutions. |
| Saved source identity/link review | [Identity records](raw/identity-reviews/) | Supplier/SKU descriptions, source packs, costing packs and inclusion/exclusion reasons, including beef and jalapeño history. Current database links and specific runtime conversions decide active behavior. |
| Drink reversals and accepted math | [Policy history](raw/policy-history/) | Preserves the temporary one-cup decision and its later reversal, restored 24-fl-oz allowance, shared-pan arithmetic, source whole-prep allocation, standard-unit and methodology context. Raw snapshot fields saying `Current` describe their capture time. The one-cup policy and October 23 **2025-only** price-cutoff decision are superseded; do not reapply them. The restored 24-fl-oz allowance is an estimate including refills, not a measured consumption or new Ops answer. |
| Latest unanswered Ops work | [22-question CSV](raw/operations/mooyah_ask_ops_questions.csv), [full source map](raw/operations/question_source_map.json), [original Ask Ops rows](raw/operations/ask_ops_source_rows.json) | **All 22 answer cells are blank.** The source map preserves all 104 original question rows, their IDs, affected recipes and the consolidation to 22 questions. Question parts and grouped wording are retained alongside them. No missing answer is inferred. |
| Earlier unanswered questionnaires | [Historical sheets and manifests](raw/historical-questionnaires/), [before-cleanup backups](raw/historical-questionnaires/backups/), [October 23 follow-ups](raw/operations/remaining_ops_questions.txt) | Context and question-removal lineage only. All backed-up CSV Ops answer cells are blank. Historical source wording, intermediate drink questions and 2025-only price statements may be superseded. |
| POS mapping review export | [Downloaded CSV](raw/pos-mapping-review/mooyah_plum_recipe_matches_reviewed.csv), [other export version](raw/pos-mapping-review/plum_recipe_matches.csv) | The downloaded filename says reviewed, but **all 488 rows are Not reviewed**. The other saved export also has no reviews. Do not infer that these are human-approved mappings. Accepted application mappings are preserved from the database separately. |
| Scenario-only assumptions | [Analysis evidence](raw/analysis-only/) | Packaging quantities, proposed approvals and local meal-assembly corrections remain analysis-only or unconfirmed. A raw `applied: true` flag can mean applied to an analysis scenario; it is not production application, Ops approval or permission to replace runtime rules. |

## Important scope distinctions

The source recipe quantity and the purchasing conversion are separate decisions. For example, a listed 10-oz shake input is not evidence that a gallon-based purchase contains a measured weight. The saved ice-cream-mix density remains an estimate. Likewise, direct piece-count conversions preserve a source case count, while avocado fruit count, cross-product drained yield and supplier equivalence retain their explicit assumptions. An accepted product match does not confirm a portion, yield, pack conversion, purchase price or full recipe cost.

An estimate may be accepted for use while Ops review remains pending. A total for all listed inputs does not establish sold-meal completeness, waste, packaging or historical recipe versions. Those limitations remain in the original ledgers and current runtime rules.

## Verify the archive

From the repository root:

```sh
python3 gcp-backend/data/recipeCatalog/recovery/2026-10-28/decisions/verify_manifest.py
```

The verifier needs only Python's standard library and the archived files. It checks the manifest hashes and byte counts, the checksum index, duplicate paths, unexpected raw files, and the key review/answer counts. It does not need the expired staging database, original Downloads directory or scratch folder.

## What is not claimed or included

No browser-local unsaved selection, deleted record, unreceived Ops answer or unrecorded conversation is reconstructed. The eight downloaded Ops answers and saved ledgers are the available original written records. The latest 22-question sheet is still unanswered.

Screenshots, HTML reports, runtime logs, credentials, generated recipe-cost snapshots and large raw invoice/receipt/workbook datasets are excluded from this decision archive. The two earlier assumption exports with no decisions and no notes are listed with their original hashes under `examinedUnreviewedTemplatesNotCopied` in the manifest. They contain no additional human choices. CSV decision rows, original local ledgers/backups and the separate database recovery preserve the decision state without treating generated reports as new approvals.

Do not mass-format `raw/` files: formatting changes their original bytes and invalidates the source hashes. Any future correction should be a new decision record with explicit provenance, not an edit to historical evidence.
