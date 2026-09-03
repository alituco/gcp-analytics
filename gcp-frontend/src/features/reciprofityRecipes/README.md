# Reciprofity recipe viewer

This feature is the read-only Dunn Brothers recipe catalog. It intentionally
does only two things:

1. Lists and searches recipes.
2. Shows the selected recipe's full component hierarchy, including products
   attached to each ingredient.

The component hierarchy is recursive because a Reciprofity recipe can contain
another recipe. The API resolves that hierarchy; the frontend preserves it
rather than flattening or recalculating ingredient quantities.

## Routes and API

- Page: `/app/analytics/reciprofity-recipes`
- List: `GET /api/dunn/reciprofity/recipes`
- Detail: `GET /api/dunn/reciprofity/recipes/:recipeId`

The selected recipe ID is stored in the page URL as `?recipeId=...`. The Back
button removes it and returns to the existing in-memory list and search.

## Access

The page uses the existing `analytics.read` capability and requires access to
the `dunn_brothers` brand. The API must enforce the same rules. Recipe data is
brand-wide reference data and is not filtered by a user's store assignments.

The analytics registry marks this module as `development` while the catalog is
available only in staging. Change the module to `ready` only after the schema
and data are also deployed to production.

## Deliberate V1 exclusions

- Editing recipes or ingredients
- Pricing-history screens
- Cost calculations or unit normalization
- Exporting data
- Advanced filters, charts, or dashboards
