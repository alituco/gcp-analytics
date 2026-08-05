# GCP Analytics

GCP Analytics is a restaurant analytics app with a Next.js frontend, an
Express/TypeScript backend, and supporting Plum scraping/report delivery tools.

## Apps

| App           | Path             | Purpose                                       |
| ------------- | ---------------- | --------------------------------------------- |
| Frontend      | `gcp-frontend/`  | Next.js dashboard UI                          |
| Backend       | `gcp-backend/`   | Express API, auth, analytics services         |
| Plum scraping | `plum_scraping/` | Host-side Plum scraping/report helper service |

## Local Development

Frontend:

```bash
cd gcp-frontend
npm ci
npm run dev
```

Backend:

```bash
cd gcp-backend
npm ci
npm run dev
```

Common checks:

```bash
npm run typecheck
npm run lint
npm run build
```

Run those from the app folder you changed.

## Documentation

Start here:

- [Docs Index](docs/README.md)
- [Development Workflow](docs/DEVELOPMENT.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Rusty Taco Data Pipelines](docs/data-pipelines/rusty-taco.md)
- [Rusty Taco Athena Table Catalog](docs/athena/rusty-taco-table-catalog.md)
- [Adding A Dashboard](docs/ADDING_A_DASHBOARD.md)
- [Data Sources](docs/DATA_SOURCES.md)
- [Feature README Template](docs/FEATURE_README_TEMPLATE.md)

Feature-level docs live next to the feature:

- [Feature Docs Index](docs/features/README.md)

## Documentation Rule

When a feature uses backend data, its README should name:

- frontend route
- frontend feature folder
- backend endpoint(s)
- backend service/controller files
- database table(s)
- metric source-of-truth notes
- known gotchas

For database details, query Neon directly when possible. Existing schema docs can
drift.
