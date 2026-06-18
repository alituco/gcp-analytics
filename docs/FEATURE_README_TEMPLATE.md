# Feature README Template

Copy this into `gcp-frontend/src/features/<feature>/README.md` and fill it in.

## Overview

Short description of what the feature does and who uses it.

## Route

- Frontend route:
- Feature folder:
- Analytics registry entry:

## User Workflow

What the user can do on this page.

## Frontend Structure

| Path                         | Purpose                               |
| ---------------------------- | ------------------------------------- |
| `components/`                | Main UI and presentational components |
| `api/`                       | Frontend API client functions         |
| `hooks/`                     | State, loading, caching, transforms   |
| `types.ts` or `api/types.ts` | Feature-specific types                |

## Backend Endpoints

| Endpoint   | Method | Controller | Service |
| ---------- | ------ | ---------- | ------- |
| `/api/...` | `GET`  | `...`      | `...`   |

## Data Sources

| Table          | Columns Used           | Purpose                |
| -------------- | ---------------------- | ---------------------- |
| `schema.table` | `column_a`, `column_b` | What this table drives |

## Metric Definitions

Document formulas that a user might question.

Example:

```text
comp_growth = ((current_net_sales - ly_net_sales) / abs(ly_net_sales)) * 100
```

## Known Gotchas

- Date alignment rules
- Null/no-data behavior
- Whether values are dollars or cents
- Any source-of-truth decisions

## Verification

Minimal checks to run after changing this feature.

```bash
cd gcp-frontend
npm run typecheck
npm run lint

cd ../gcp-backend
npm run typecheck
npm run lint
```
