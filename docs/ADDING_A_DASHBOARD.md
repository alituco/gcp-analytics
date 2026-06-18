# Adding a dashboard (Analytics)

This repo uses a simple, scalable “feature module + registry + thin pages” structure so dashboards can be added independently.

## 0) Quick mental model

- **Page** (thin): `gcp-frontend/pages/app/analytics/<slug>.tsx`
  - Only does auth guard + layout wrapper + renders the feature component.
- **Feature module** (everything for one dashboard): `gcp-frontend/src/features/<featureName>/`
  - `api/` (types + API client)
  - `hooks/` (fetch + transform data for UI)
  - `components/` (UI/dashboard)
  - `index.ts` (barrel exports)
- **Registry** (shows up on Analytics home): `gcp-frontend/src/config/analyticsRegistry.ts`

---

## 1) Pick a slug + feature name

Example:

- slug: `hourly-sales`
- feature folder: `hourlySales`

---

## 2) Add the feature module

Create:

- `gcp-frontend/src/features/<featureName>/api/types.ts`
- `gcp-frontend/src/features/<featureName>/api/<featureName>Api.ts`
- `gcp-frontend/src/features/<featureName>/hooks/use<FeatureName>.ts`
- `gcp-frontend/src/features/<featureName>/components/<FeatureName>Dashboard.tsx`
- `gcp-frontend/src/features/<featureName>/index.ts`
- `gcp-frontend/src/features/<featureName>/README.md`

Expectations to keep files clean:

### `api/<feature>Api.ts`

- Use `apiGet` from `gcp-frontend/src/lib/api/client.ts`

### `hooks/use<Feature>.ts`

- Owns:
  - loading/error state
  - calling API
  - mapping backend payload → UI-friendly “rows/cards/series”
- Keep `components` mostly presentational.

### `components/<Feature>Dashboard.tsx`

- Use the shared UI kit components already in the project.
- Do not call `fetch` directly here.

### `index.ts`

Export only what the page needs, usually:

- `export { default as <Feature>Dashboard } from "./components/<Feature>Dashboard";`

### `README.md`

Use `docs/FEATURE_README_TEMPLATE.md`. At minimum, document:

- route
- backend endpoint(s)
- database table(s)
- metric definitions
- known gotchas

---

## 3) Add a thin page route

Create:

- `gcp-frontend/pages/app/analytics/<slug>.tsx`

Pattern:

- call `useRequireAuth()`
- render the feature dashboard component

You can copy an existing page:

- `pages/app/analytics/net-sales.tsx`
- `pages/app/analytics/hourly-sales.tsx`

---

## 4) Register it on the Analytics home

Edit:

- `gcp-frontend/src/config/analyticsRegistry.ts`

Add an entry:

- `title`: shown on the Analytics home
- `status`: `"wip" | "ready"`

Once added, it will appear at:

- `/app/analytics`

---

## 5) Backend: add an endpoint (if needed)

Dashboards should consume backend endpoints under the Dunn routes, e.g.:

- `GET /dunn/stores`
- `GET /dunn/dashboard` (daily)
- `GET /dunn/hourly-sales` (hourly)

Steps:

1. Add controller in:
   - `gcp-backend/src/controllers/dunn.controller.ts`
2. Wire route in:
   - `gcp-backend/src/routes/dunn.routes.ts`
3. Keep payload small + predictable

Tip:

- Prefer returning data already aggregated for the dashboard (avoid sending raw rows when possible).

---

## 6) Verify quickly

- The dashboard appears on `/app/analytics`
- Clicking it loads `/app/analytics/<slug>`
- No client-side fetch inside the component (hook owns it)

---

## Example references

- Feature module:
  - `gcp-frontend/src/features/netSales/`
  - `gcp-frontend/src/features/hourlySales/`
- Thin pages:
  - `gcp-frontend/pages/app/analytics/net-sales.tsx`
  - `gcp-frontend/pages/app/analytics/hourly-sales.tsx`
- Registry:
  - `gcp-frontend/src/config/analyticsRegistry.ts`
