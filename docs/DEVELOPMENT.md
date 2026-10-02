# Developer Workflow (PRs + CI)

This repo contains **two Node/TypeScript apps**:

- **Frontend:** `gcp-frontend/` (Next.js)
- **Backend:** `gcp-backend/` (Express + TypeScript)

The goal of our workflow is simple: **run the same checks locally that CI will run in GitHub Actions**, so PRs merge cleanly.

---

## Branch model (what to target)

- Work happens in feature branches off **`dev`**
- Open PRs **into `dev`**
- When ready to release, we merge **`dev → prod`**
- **Deployments happen on pushes to `prod`** (see `DEPLOYMENT.md`)

---

## What runs in CI on every PR

GitHub Actions workflow: `.github/workflows/ci.yml`

It runs **two jobs** in parallel. For now, the only automated test suite in
the pipeline is the backend Daily Sales dashboard/report parity contract.

### Frontend job (`gcp-frontend/`)

1. `npm ci`
2. `npm run format:check`
3. `npm run lint`
4. `npm run typecheck`
5. `npm run build`

No frontend tests currently run in the pipeline.

### Backend job (`gcp-backend/`)

1. `npm ci`
2. `npm run format:check`
3. `npm run lint`
4. `npm run typecheck`
5. `npm run test:daily-sales-report-parity`
6. `npm run build`

The parity suite has exactly two brand contracts, Rusty and Dunn. With the
same report checklist and System populations, it reconciles the
Daily Sales page's KPI cards, Purchase Activity, Time Horizon Comparison, and
every Store Performance row to the pre-render data used by the emailed sales
and traffic PDFs. Daypart, revenue-center, and Momos metrics are intentionally
outside the contract because those values do not exist in the emailed daily
reports.

Rusty's System contract includes valid sales and traffic from all authorized
historical stores in both current and LY periods, independent of the report
checklist. The checklist still controls detail and comp rows. Regression cases
retain current-year revenue from removed stores such as Rockford and
Beavercreek, preserve explicitly filtered and authorization-limited scopes, and
verify that scheduled and manual PDF delivery keep these populations separate.

The production deploy workflow runs the same parity suite before building or
deploying images, so a direct push to `prod` cannot bypass this gate.

---

## What you should run before committing (local)

Run these from each folder:

### Frontend

```bash
cd gcp-frontend
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run build
```

### Backend

```bash
cd gcp-backend
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run test:daily-sales-report-parity
npm run build
```

If both pass locally, your PR should pass CI too.

---

## Pre-commit formatting (Husky + lint-staged)

Frontend has:

- `husky` via `"prepare": "husky"`
- `lint-staged` configured to run Prettier on staged files:
  - `*.{ts,tsx,js,jsx,json,css,md}` → `prettier -w`

### What this means

- When you commit, staged files are auto-formatted.
- CI still runs `prettier -c .` to verify formatting repo-wide.

**Tip:** if CI fails due to formatting, fix it locally with:

```bash
# frontend or backend (wherever you changed files)
npm run format
```

Then commit the formatted changes.

---

## Local dev setup

### Backend env (`gcp-backend/.env`)

Example keys you may need:

- `PORT` (backend listen port)
- `DATABASE_URL`
- `CORS_ORIGIN`
- AWS/Athena vars if you’re running Athena calls locally

Run backend:

```bash
cd gcp-backend
npm ci
npm run dev
```

### Frontend env (`gcp-frontend/.env.local`)

Example:

```env
NEXT_PUBLIC_API_BASE_URL=http://localhost:4001
```

Run frontend:

```bash
cd gcp-frontend
npm ci
npm run dev
```

**Important:** `NEXT_PUBLIC_*` values are baked into the Next.js build. If you change `.env.local`, restart `npm run dev`. For production, that value is injected at build time in the Docker/CI pipeline (see `DEPLOYMENT.md`).

---

## Common CI failures and how to fix

### 1) Prettier check failed

Fix:

```bash
npm run format
```

Then commit.

### 2) Lint failed

- Frontend: `npm run lint` (Next lint)
- Backend: `npm run lint` (ESLint)

Fix the rule violations and re-run.

### 3) Typecheck failed

Fix TS errors:

```bash
npm run typecheck
```

### 4) Frontend build failed (PostCSS / Sass)

Frontend build runs:

- `sass` then `postcss` then `next build`

Make sure dependencies are installed:

```bash
cd gcp-frontend
npm ci
npm run build
```

---

## PR checklist (copy/paste)

Before opening a PR:

- [ ] Branch created off `dev`
- [ ] Frontend format, lint, typecheck, and build pass (if touched)
- [ ] Backend format, lint, typecheck, parity test, and build pass (if touched)

---

## Notes on tests

The repository retains broader frontend/backend test commands for optional
local regression work, but CI and production deployment intentionally run only:

```bash
cd gcp-backend
npm run test:daily-sales-report-parity
```

Expand the pipeline test set deliberately when the temporary focused-gate
policy changes.
