# Recipe catalog

Recipe imports, purchase-based costing and POS meal assembly. This folder layout does not change prices, recipe quantities, conversions or saved approvals.

| Folder             | Purpose                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `imports/`         | Recipe, ingredient, product, cost and purchase imports; workbook reader and shared import types. |
| `pos/`             | POS mappings, receipt imports and mapping-review CSV handling.                                   |
| `costing/`         | Recipe cost history and live sales/meal-cost calculations.                                       |
| `rules/purchases/` | Purchase pack conversions and scoped purchasing estimates.                                       |
| `rules/recipes/`   | Recipe portions, prep/batch allocations and specific Ops answers.                                |
| `rules/drinks/`    | Fountain contents and the current Tractor serving policy.                                        |
| `archive/`         | Superseded policy files and the old-to-new path record.                                          |

Tests stay beside their implementation. Rule JSON stays beside the code that uses it.

Where to look:

- **Purchase conversions:** [approvedPurchaseConversions.v1.json](rules/purchases/approvedPurchaseConversions.v1.json).
- **Portions and batch rules:** [acceptedRecipeAssumptions.ts](rules/recipes/acceptedRecipeAssumptions.ts) applies the recipe rules; the JSON files in the same folder hold their values and evidence.
- **Ops answers:** [opsRecipeConfirmations.v1.json](rules/recipes/opsRecipeConfirmations.v1.json). These confirm the specific portion or yield recorded, not every part of a recipe.
- **Current Tractor policy:** [tractorServingEstimate.v1.json](rules/drinks/tractorServingEstimate.v1.json), used by [sharedTractorPolicy.ts](rules/drinks/sharedTractorPolicy.ts). The version inside the JSON is authoritative; the retained `.v1.json` filename is not a claim that it contains the first policy revision.
- **Import commands:** [recipe definitions](../../scripts/import_recipe_catalog.ts), [products](../../scripts/import_recipe_catalog_products.ts), [purchases](../../scripts/import_recipe_catalog_purchase_history.ts), [POS mappings](../../scripts/import_recipe_catalog_pos_mappings.ts) and [receipts](../../scripts/import_recipe_catalog_pos_receipts.ts). CLI entry points remain in `src/scripts/` and retain their staging/apply guards.

Saved product-match approvals live in the database tables `recipe_catalog.product_match_reviews` and `recipe_catalog.product_match_review_history`, not these JSON files. An accepted estimate is not an Ops confirmation.

For MOOYAH, an active Corporate Viewer must have MOOYAH explicitly selected and the `reciprofity-recipes` read grant on the same profile. That grant includes viewing ingredient and product purchase history across stores, viewing recipe costs, creating, duplicating and editing recipes, and resolving recipe flags. The API checks the effective user on every request, including during View as. All Brands, Custom Staff and legacy catalog grants alone do not qualify.

Recipe sales, product matching and iTrade imports require Platform Admin access. The Recipes grant confers no sales dashboard permissions. Dunn Recipe Viewer remains read-only.

Historical reports and database provenance retain their original paths and hashes. Use [archive/relocations.json](archive/relocations.json) to find a moved file; superseded policy JSON retains its original bytes. Archived policies are not selected by the runtime calculator.

From `gcp-backend/`, run `npm run test:recipe-catalog`, `npm run typecheck` and `npm run build`. The build includes the workbook reader beside the compiled import code.
