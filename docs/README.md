# Documentation Index

This folder holds repo-wide documentation. Feature-specific details belong next
to the feature under `gcp-frontend/src/features/<feature>/README.md`.

## Start Here

| Doc                                                        | Use It For                                     |
| ---------------------------------------------------------- | ---------------------------------------------- |
| [Development](DEVELOPMENT.md)                              | Branch model, CI, local checks                 |
| [Deployment](DEPLOYMENT.md)                                | GitHub Actions, Docker, VPS deploys            |
| [Architecture](ARCHITECTURE.md)                            | Mermaid diagrams for app and data flows        |
| [Rusty Taco Pipelines](data-pipelines/rusty-taco.md)       | Deployed Rusty flows, schedules, and consumers |
| [Rusty Athena Catalog](athena/rusty-taco-table-catalog.md) | Rusty Raw/Bronze/Silver table dependencies     |
| [Adding A Dashboard](ADDING_A_DASHBOARD.md)                | How to add a new analytics page                |
| [Data Sources](DATA_SOURCES.md)                            | Canonical tables and metric source notes       |
| [Feature README Template](FEATURE_README_TEMPLATE.md)      | Standard structure for feature docs            |
| [Feature Docs](features/README.md)                         | Index of feature-level READMEs                 |

## Database Docs

The current database source of truth is Neon itself. Prefer a direct schema query
over trusting old markdown snapshots.

Useful live schema query:

```sql
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = '<table_name>'
order by ordinal_position;
```

Existing schema snapshots:

- [DB Notes](db/db.md)
- [Raw Schema Capture](db/schema.md)

Treat these as references, not guarantees.

## Feature Docs

Each meaningful dashboard or workflow should get a README next to the feature
folder. The minimum sections are:

- overview
- route
- backend endpoints
- data sources
- important metric definitions
- known gotchas
- verification checklist

Use [Feature README Template](FEATURE_README_TEMPLATE.md) when adding the next
one.
