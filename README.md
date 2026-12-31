# Middleware Chat Webhook (Uptime Kuma → Google Chat)

Self-hosted webhook middleware powered by **Temporal**, **Node.js**, and **Puppeteer** to reliably receive **Uptime Kuma** alerts, capture a live webpage screenshot, upload it, and deliver clean incident cards to **Google Chat** with built-in retry handling and isolated execution logs.

- **Docker Hub:** `alan1612/middleware-chat-webhook`
- **Tags:** `latest`, `v1.0.0`

---

## Features

- **Multi-Route Webhook Registry** — Manage multiple Uptime Kuma webhook routes from a single Web Dashboard (`:8080/webhooks`), each with its own Google Chat Webhook URL, slug, and engineer mention.
- **Auto-Generated Post URL** — One-click copyable endpoint URL (`http://<host>:3000/webhook/<slug>`).
- **Reliable Queue & Retry (Temporal)** — Alerts are queued via Temporal (`uptime-kuma-sre-queue`) so transient network or screenshot failures are automatically retried.
- **Automated Screenshot Capture** — Headless Chrome via Puppeteer captures the target URL when an incident occurs.
- **Custom Incident Card Formatting** — Clean Google Chat cards without cluttered mentions in the header, displaying `Message: Tolong di cek @user.` based on each route's configuration.
- **Live Tester UI** — Send test alerts directly from `:8080/tester` without waiting for a real downtime event.
- **Isolated Execution Logs & Auto-Flush** — View per-route logs at `:8080/logs` with automatic SQLite log pruning every 24 hours (default retention: `10` days).

---

## Architecture

```text
Uptime Kuma ──(POST /webhook/:slug)──► middleware-app (:3000 Webhook / :8080 Dashboard)
                                            │
                                            ├──► SQLite (/app/data/app.db)
                                            └──► Temporal Server (:7233 / UI :8233)
                                                       │
                                                       ▼
                                            middleware-worker (Puppeteer / Chrome)
                                                       │
                                                       ▼
                                            Google Chat Space (Incident Card + Screenshot)
```

---

## Quick Start (For Users)

No `git clone`, `npm install`, or manual `chmod` required.

### 1. Create `docker-compose.yml`

```yaml
services:
  temporal:
    image: temporalio/temporal:latest
    user: "0:0"
    command: >
      server start-dev
      --ip 0.0.0.0
      --db-filename /data/temporal.db
    ports:
      - "7233:7233"
      - "8233:8233"
    volumes:
      - temporal_data:/data
    restart: unless-stopped

  middleware-app:
    image: alan1612/middleware-chat-webhook:v1.0.0
    ports:
      - "3000:3000"
      - "8080:8080"
    environment:
      - TEMPORAL_ADDRESS=temporal:7233
      - WEBHOOK_PORT=3000
      - DASHBOARD_PORT=8080
      - LOG_RETENTION_DAYS=10
    volumes:
      - app_data:/app/data
    depends_on:
      - temporal
    restart: unless-stopped

  middleware-worker:
    image: alan1612/middleware-chat-webhook:v1.0.0
    command: ["node", "worker.js"]
    environment:
      - TEMPORAL_ADDRESS=temporal:7233
      - CHROME_PATH=/home/pptruser/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome
    volumes:
      - app_data:/app/data
    depends_on:
      - temporal
    restart: unless-stopped

volumes:
  temporal_data:
  app_data:
```

### 2. Start the Stack

```bash
docker compose pull && docker compose up -d
```

### 3. Access the UI

| Service | URL | Description |
| :--- | :--- | :--- |
| **Webhook Registry** | `http://localhost:8080/webhooks` | Add, enable/disable, and copy webhook URLs |
| **Live Tester** | `http://localhost:8080/tester` | Trigger test alerts manually |
| **Execution Logs** | `http://localhost:8080/logs` | View status (`QUEUED` / `COMPLETED`) and screenshot links |
| **Temporal UI** | `http://localhost:8233` | Inspect workflows, retries, and task queues |

### 4. Configure Uptime Kuma

1. Open **Settings → Notifications → Setup Notification**.
2. Set **Notification Type** to **`Webhook`**.
3. Set **Post URL** to **`http://<HOST_IP>:3000/webhook/<slug>`** *(use your host/LAN IP, not `localhost`, if Uptime Kuma runs inside Docker)*.
4. Set **HTTP Method** to **`POST`**.
5. Set **Request Body** to **`Preset - application/json`**.
6. Click **Test** and **Save**.

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `TEMPORAL_ADDRESS` | `temporal:7233` | Temporal server gRPC endpoint |
| `WEBHOOK_PORT` | `3000` | HTTP port for incoming Uptime Kuma webhooks |
| `DASHBOARD_PORT` | `8080` | HTTP port for the Web Dashboard |
| `LOG_RETENTION_DAYS` | `10` | Days before old SQLite logs are auto-pruned |
| `CHROME_PATH` | `/home/pptruser/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome` | Explicit Chromium binary path used by Puppeteer inside the container |

---

## Common Operations

```bash
# Check container status
docker compose ps

# Follow worker logs
docker compose logs -f middleware-worker

# Update to latest image
docker compose pull && docker compose up -d

# Stop all services
docker compose down
```

---

## Developer Guide

### Project Structure

| File / Directory | Purpose |
| :--- | :--- |
| `middle-server.js` | Express API for webhooks (`:3000`), Dashboard backend (`:8080`), and 24-hour SQLite log auto-pruning |
| `worker.js` | Temporal worker polling `uptime-kuma-sre-queue` |
| `workflows.js` | Temporal workflow definition and Google Chat card template |
| `activities.js` | Puppeteer screenshot capture and image upload logic |
| `db.js` | SQLite schema and database helpers (`/app/data/app.db`) |
| `public/` | Static Dashboard UI (`webhooks.html`, `tester.html`, `logs.html`) |
| `.github/workflows/CI-function.yml` | Automated CI/CD pipeline (syntax check, Temporal dry-run, Docker Buildx & push) |
| `Dockerfile` | Based on `ghcr.io/puppeteer/puppeteer:23.11.1` with preconfigured `CHROME_PATH` and `pptruser` ownership |

### Local Build & Run

```bash
git clone <YOUR_REPO_URL>
cd middleware-chat-webhook
docker compose up -d --build
```

### Customizing Google Chat Card Format

Edit `workflows.js` (header text & card footer message), then rebuild and restart the worker:

```bash
docker compose up -d --build middleware-worker
```

### Building & Pushing a New Release (Docker Hub — Manual)

```bash
docker login -u alan1612

docker tag middleware-chat-webhook-middleware-app:latest alan1612/middleware-chat-webhook:latest
docker tag middleware-chat-webhook-middleware-app:latest alan1612/middleware-chat-webhook:v1.0.0

docker push alan1612/middleware-chat-webhook:v1.0.0
docker push alan1612/middleware-chat-webhook:latest
```

### CI/CD Pipeline & Release Workflow (GitHub Actions)

Repository uses **GitHub Actions** (`.github/workflows/CI-function.yml`) with **Buildx + GitHub Actions caching** and `npm` cache.

**Required Repository Secrets** (*Settings → Secrets and variables → Actions → Repository secrets*):
- `DOCKERHUB_USERNAME` (`alan1612`)
- `DOCKERHUB_TOKEN` (Docker Hub Personal Access Token with **Read & Write** permission)

**Pipeline Behavior:**

| Event / Branch | Jobs Run | Docker Hub Tags |
| :--- | :--- | :--- |
| Push to `feature`, `**/feature`, or `**/hotfix` | `validate-code` → `verify-feature-image` (manifest, metadata, fresh pull & smoke test) | `dev-<sha>` |
| Push to `main` | `validate-code` → `push-main-image` | `latest`, `sha-<sha>` |
| Push Git tag `v*.*.*` | `validate-code` → `push-main-image` | `vX.Y.Z`, `X.Y`, `sha-<sha>` |

**Adding Features & Releasing a New Version:**

1. Create a feature branch:
   ```bash
   git checkout -b <nama-fitur>/feature
   ```
2. Commit and push the feature branch (triggers CI check & `dev-<sha>` verification):
   ```bash
   git add .
   git commit -m "feat: describe your change"
   git push -u origin <nama-fitur>/feature
   ```
3. Verify GitHub Actions are green, test the `dev-<sha>` image if needed, then open a **Pull Request** and **Merge into `main`** (automatically updates `latest`).
4. Create and push a release tag on `main`:
   ```bash
   git checkout main && git pull origin main
   git tag v1.1.0
   git push origin v1.1.0
   ```
5. *(Optional)* Go to **GitHub → Releases → Draft a new release**, select tag `v1.1.0`, click **Generate release notes**, and publish.

### Deployment Notes

- **Security:** The dashboard (`:8080`) has no built-in authentication. Place it behind a reverse proxy (Nginx/Traefik/Cloudflare Tunnel) with Basic Auth or IP allowlisting before exposing it outside a private network.
- **Kubernetes:** Works well with a single replica sharing a PVC for `/app/data` (or run `middleware-app` and `middleware-worker` as sidecar containers inside one Pod if using `ReadWriteOnce` storage). For multi-replica scaling, migrate SQLite to PostgreSQL.
- **Serverless:** Because SQLite is local and the Temporal worker requires a long-running polling process, serverless platforms are not recommended without moving to a managed database and always-on worker configuration.
