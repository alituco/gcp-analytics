# CLAUDE.md — GCP Analytics Dashboard

This file gives a new Claude instance everything it needs to work on this project without prior context.

---

## Project Overview

A full-stack sales analytics dashboard for the **Dunn Brothers** coffee franchise. Shows daily/weekly/hourly sales metrics, store performance rankings, KPI cards, trend charts, and YoY comparisons.

**Monorepo layout:**
```
gcp-frontend/   — Next.js 15 frontend (port 3000)
gcp-backend/    — Express 5 + TypeScript backend (port 4000)
docs/           — Architecture and workflow documentation
```

**Main branch:** `dev` (feature branches PR into `dev`; `dev → prod` triggers deployment)

---

## Local Dev Setup

### 1. Install dependencies

```bash
cd gcp-frontend && npm ci
cd gcp-backend && npm ci
```

### 2. Environment variables

**`gcp-backend/.env`** (copy from `.env.example`):
```env
DATABASE_URL=postgres://...     # Neon Postgres connection string
PORT=4000
CORS_ORIGIN=http://localhost:3000
JWT_SECRET=dev_secret
COOKIE_NAME=gcp_auth
NODE_ENV=development
```

**`gcp-frontend/.env.local`** (copy from `.env.local.template`):
```env
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000
```

> `NEXT_PUBLIC_*` vars are baked at build time. Restart `npm run dev` after changing `.env.local`.

### 3. Run the apps

```bash
# Terminal 1
cd gcp-backend && npm run dev    # http://localhost:4000

# Terminal 2
cd gcp-frontend && npm run dev   # http://localhost:3000
```

### 4. Login

Default test account: `admin@dunn.com` / `supersecret`

Create a user with: `cd gcp-backend && npm run user:create`

> **Dev shortcut:** `BYPASS_AUTH = true` is set in the frontend, so pages load without actually logging in. Set to `false` to test real auth flow.

---

## Architecture

### Frontend (`gcp-frontend/`)

**Pages** are thin wrappers in `pages/app/analytics/<slug>.tsx`. They:
1. Call `useRequireAuth()` for auth guard
2. Render the feature dashboard component

**Feature modules** live in `src/features/<featureName>/` and own all logic for one dashboard:
```
api/        — TypeScript types + API client call (uses apiGet from src/lib/api/client.ts)
hooks/      — fetch + transform data (owns loading/error state, maps backend → UI)
components/ — presentational components (no direct fetch calls)
index.ts    — barrel export
```

**Registry** (`src/config/analyticsRegistry.ts`) — controls what appears on the `/app/analytics` hub page. Add an entry here to make a dashboard discoverable.

**Key shared pieces:**
- `src/lib/api/client.ts` — `apiGet` wrapper for all backend calls
- `src/lib/auth/useRequireAuth.ts` — client-side auth guard hook
- `shared/layouts-components/` — `ContentLayout` (authenticated pages), `AuthenticationLayout` (login)
- `shared/redux/` — Redux store

**Current dashboards:**

| Route | Status | Feature module |
|-------|--------|----------------|
| `/app/analytics/daily-sales` | Ready | `dailySales` |
| `/app/analytics/weekly-sales` | Ready | `weeklySales` |
| `/app/analytics/net-sales` | Ready | `netSales` |
| `/app/analytics/hourly-sales` | WIP | `hourlySales` |
| `/app/analytics/annual-sales` | WIP | — |

### Backend (`gcp-backend/`)

**Stack:** Express 5, TypeScript, PostgreSQL (Neon via `pg` Pool), JWT cookies

**Route map:**

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/api/health` | No | Health check |
| POST | `/api/auth/login` | No | Login → sets JWT cookie |
| GET | `/api/auth/me` | Yes | Current user |
| POST | `/api/auth/logout` | No | Clears cookie |
| GET | `/api/dunn/stores` | No | List stores by brand |
| GET | `/api/dunn/dashboard` | No | Daily metrics + YoY |
| GET | `/api/dunn/hourly-sales` | No | Hourly metrics |

**Key files:**
- `src/app.ts` — Express setup, CORS, cookie-parser, routes
- `src/config/db.ts` — Postgres Pool (max 5 connections)
- `src/config/env.ts` — Validated env vars
- `src/controllers/dunn.controller.ts` — Dashboard data queries
- `src/controllers/auth.controller.ts` — Login/logout
- `src/middleware/requireAuth.ts` — JWT verification

### Database (Neon Postgres)

Three tables — see `docs/NEON_DB_SCHEMA.md` for full DDL.

- **`users`** — auth (id, email, password_hash, role, is_active)
- **`daily_store_metrics`** — PK `(brand, store_name, day)`, daily sales KPIs
- **`hourly_store_metrics`** — PK `(brand, store_name, hour)`, `hour` is `timestamptz`

---

## Adding a New Dashboard

See `docs/ADDING_A_DASHBOARD.md` for the full guide. Short version:

1. Create feature module at `src/features/<featureName>/` (api/, hooks/, components/, index.ts)
2. Create thin page at `pages/app/analytics/<slug>.tsx`
3. Register it in `src/config/analyticsRegistry.ts`
4. Add backend endpoint to `dunn.controller.ts` + `dunn.routes.ts` if needed

Copy `netSales` or `hourlySales` as a reference — they are the cleanest examples.

---

## CI / Quality Checks

Run these before every PR (matches what GitHub Actions runs):

```bash
# Frontend
cd gcp-frontend
npm run ci      # format:check + lint + typecheck
npm run build   # Sass → PostCSS → next build

# Backend
cd gcp-backend
npm run ci      # format:check + lint + typecheck
npm run build   # tsc compile
```

Fix formatting issues with `npm run format` in the relevant directory.

Pre-commit: Husky + lint-staged auto-formats staged frontend files on commit.

> There are **no automated tests** yet. `npm run test` just prints "No tests yet".

---

## Key Conventions

- **No direct `fetch` in components.** Hooks own data fetching; components are presentational.
- **Use `apiGet` from `src/lib/api/client.ts`** for all API calls in feature modules.
- **Return aggregated data from the backend** — avoid sending raw rows to the frontend.
- **Thin pages pattern** — pages do auth + layout only; all dashboard logic lives in the feature module.
- **Parameterized SQL only** — never interpolate user input into queries.
- Authentication uses **HttpOnly JWT cookies** — not localStorage.

---

## Docs Index

| File | Purpose |
|------|---------|
| `docs/DEVELOPMENT.md` | Full dev workflow, CI details, common failures |
| `docs/DEPLOYMENT.md` | Deployment instructions (Docker/CI pipeline) |
| `docs/NEON_DB_SCHEMA.md` | Full database schema DDL |
| `docs/ADDING_A_DASHBOARD.md` | Step-by-step dashboard creation guide |
