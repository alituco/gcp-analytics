# Deployment (Architecture)

This repo deploys **two Docker services** and one host service:

- **Frontend**: `gcp-frontend` (Next.js) → runs on the VPS as a container, exposed on **:3003**
- **Backend**: `gcp-backend` (Node/Express) → runs on the VPS as a container, exposed on **:4001**
- **Plum host service**: `rusty-plum-host.service` (systemd, Python) → runs on VPS host, bound to **172.17.0.1:8787**

Deploys are automatic when `prod` is updated.

---

## The pipeline (CI + CD)

### 1) CI on Pull Requests
On every PR, GitHub Actions runs checks (build/lint/typecheck).  
Goal: block bad merges.

### 2) CD on `prod`
On push/merge to `prod`, GitHub Actions:

1. **Builds Docker images** for backend + frontend
2. **Pushes images to GHCR** (GitHub Container Registry)
3. **SSH’s into the VPS**, then runs:
   - `docker compose pull`
   - `docker compose up -d --remove-orphans`
   - syncs `plum_scraping` host-service files
   - runs `plum_scraping/deploy/install_rusty_plum_host.sh`
   - restarts `rusty-plum-host.service`

Key idea: **build in GitHub, run on VPS** (VPS only pulls + restarts).

---

## Why GHCR exists
GHCR is the “image store” between GitHub Actions and the VPS.

- GitHub builds/pushes images (consistent, repeatable)
- VPS pulls those exact images (fast deploys, easy rollback)

---

## Environment variables (most important part)

### Frontend: `NEXT_PUBLIC_*` is build-time
`NEXT_PUBLIC_API_BASE_URL` is baked into the Next.js client bundle when the Docker image is built.

Where it comes from:
- GitHub Repo **Variables**: `NEXT_PUBLIC_API_BASE_URL`
- Passed as a **Docker build arg** in `deploy.yml`

What it should be in prod:
- `http://<VPS_IP>:4001`


### Backend: runtime env on the VPS
Backend reads env at container startup via `env_file`:

- VPS file: `/opt/gcp-analytics/backend.env`
- Typical entries:
  - `PORT=4001`
  - `CORS_ORIGIN=http://<VPS_IP>:3003`
  - `DATABASE_URL=...`
  - `AWS_REGION=...`
  - `ATHENA_* ...`

This file stays on the VPS.

---

## VPS compose layout
On the VPS, `docker-compose.yml` points to GHCR images:

- backend: `ghcr.io/<owner>/gcp-backend:prod`
- frontend: `ghcr.io/<owner>/gcp-frontend:prod`

Ports mapping:
- frontend: `3003:3000`
- backend: `4001:4001`

---

## Required GitHub Actions secrets / vars

### Repo Variables (non-secret)
- `NEXT_PUBLIC_API_BASE_URL` = `http://<VPS_IP>:4001`

### Repo Secrets
- `VPS_HOST` = `<VPS_IP>`
- `VPS_USER` = `root` (or `ubuntu`, depending on your server)
- `VPS_SSH_KEY` = private SSH key contents used by Actions to SSH into the VPS
- `GHCR_PAT` = GitHub Personal Access Token with **read:packages**  
  - If images are private, also needs `repo`

Why `GHCR_PAT`?
- The VPS must `docker login ghcr.io` to pull images.

---

## How to verify a deploy

### In GitHub
- Actions → “Deploy (prod)” should be green

### On the VPS
```bash
cd /opt/gcp-analytics
docker compose ps
docker compose logs -f --tail=200 backend
docker compose logs -f --tail=200 frontend
systemctl status rusty-plum-host.service --no-pager
journalctl -u rusty-plum-host.service -n 200 --no-pager
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
```

The host-service installer checks `/healthz` after every restart and fails the
deployment if any packaged scraper dependency is unavailable. Individual
scrape endpoints also return `503` when only their own dependency is missing,
so an incomplete Dunn deployment cannot take Rusty ingestion offline.

---

## Mental model
PR → CI checks → merge to `prod` → build+push images → VPS pulls+restarts containers
