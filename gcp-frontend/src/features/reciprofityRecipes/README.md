# Reciprofity recipe viewer

This feature is the Dunn Brothers reference catalog for recipes, ingredients,
products, and their scraped pricing history. It deliberately presents source
data without calculating theoretical or actual usage costs that Reciprofity did
not provide.

## User experience

- The recipe list can be searched by name, recipe ID, or a real source PLU and
  filtered by the singular source category, recipe type, and fixed Dunn recipe
  tags. Scraped recipe allergens appear as compact labels in the list.
- Opening a recipe shows only its direct component rows. Ingredient, product,
  and nested-recipe names are links to focused detail views.
- Recipe, ingredient, and product detail views include a compact pricing-history
  chart with a time-range selector and an expandable accessible record table.
- The URL preserves the active recipe/ingredient/product hierarchy so the
  in-page Back controls return to the prior catalog level.

## Recipe tags

The fixed tag keys are:

- `current`
- `archive_historic`
- `lto_spring`
- `lto_summer`
- `lto_fall`
- `lto_winter`

`current` and `archive_historic` are mutually exclusive. LTO seasons are
independent labels. Tags are stored outside the imported catalog so another
Reciprofity import cannot overwrite Dunn's classifications.

Every actual tag addition or removal is written in the same database
transaction to the append-only `reciprofity.recipe_audit_events` ledger. Each
event records the exact time, before/after tag sets, authenticated user ID and
email snapshot, source, and a change-set ID. Saving an unchanged tag set does
not create a false event. The ledger has generic subject, event, old/new value,
and metadata fields so future recipe edits can use the same history. Audit data
is backend-only in this version and is intentionally not displayed in the
recipe detail page.

## Routes and API

- Page: `/app/analytics/reciprofity-recipes`
- List: `GET /api/dunn/reciprofity/recipes`
- Recipe detail: `GET /api/dunn/reciprofity/recipes/:recipeId`
- Recipe tags: `PUT /api/dunn/reciprofity/recipes/:recipeId/tags`
- Recipe audit: `GET /api/dunn/reciprofity/recipes/:recipeId/audit?limit=100`
- Ingredient detail: `GET /api/dunn/reciprofity/ingredients/:ingredientId`
- Product detail: `GET /api/dunn/reciprofity/products/:productId`

## Data-display rules

- `category` is the displayed and filterable Reciprofity category. It is not
  merged with the separate `categories[]` field.
- Recipe IDs are never relabeled as PLUs. A real PLU is shown only when present.
- Missing numeric values are omitted; numeric zero remains a valid value.
- Recipe `marginFraction` is formatted as a fraction (`0.185` becomes `18.5%`).
  Historical `marginFoodCostPercent` values are already percentage points.
- Missing dates are never filled or interpolated. Undated records remain in the
  expandable table but are not plotted.
- Pricing ranges are anchored to the latest recorded price date, not today's
  date, so historical catalogs remain useful even when their newest record is
  several years old. The default `All` range preserves the complete history.
- Product price histories are separated by price unit. Ambiguous source rows
  are never guessed onto a product.
- Ingredient charts prefer the exact history for the primary purchasing
  product, falling back to native ingredient serving-cost history only when no
  exact primary-product price series exists and the native history contains a
  meaningful non-zero cost. All-zero placeholder history is presented as
  unavailable rather than as a free ingredient.

## Access

The page requires the existing `analytics.read` capability and explicit access
to the `dunn_brothers` brand. The API enforces the same brand-wide access rules;
recipe data is not restricted by store assignments.

The module is production-ready for Dunn Brothers accounts. Rusty-only accounts
cannot discover the module in navigation and are rejected by both the page and
API authorization layers.
