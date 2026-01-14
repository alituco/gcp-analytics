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

It runs **two jobs** (in parallel):

### Frontend job (`gcp-frontend/`)
1. `npm ci`
2. `npm run ci`
3. `npm run build`

Frontend `npm run ci` expands to:

- `npm run format:check` (Prettier check)
- `npm run lint` (Next lint)
- `npm run typecheck` (TS noEmit)
- `npm run test` (**currently just prints “No tests yet”**)

### Backend job (`gcp-backend/`)
1. `npm ci`
2. `npm run ci`
3. `npm run build`

Backend `npm run ci` expands to:

- `npm run format:check` (Prettier check)
- `npm run lint` (ESLint)
- `npm run typecheck` (TS noEmit)

---

## What you should run before committing (local)

Run these from each folder:

### Frontend
```bash
cd gcp-frontend
npm ci
npm run ci
npm run build
```

### Backend
```bash
cd gcp-backend
npm ci
npm run ci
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
- [ ] Frontend: `npm run ci` and `npm run build` pass (if you touched frontend)
- [ ] Backend: `npm run ci` and `npm run build` pass (if you touched backend)

---

## Notes on tests

There are **no automated tests yet**.
- Frontend `npm run test` currently prints: “No tests yet”
- Backend has no test script in CI

When we add tests later, we’ll update:
- `frontend: test` → `vitest`/`jest` (or similar)
- `backend: test` → `vitest`/`jest` + supertest (or similar)
And CI will start enforcing real test runs.

