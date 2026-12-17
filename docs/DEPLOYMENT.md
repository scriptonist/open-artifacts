# Deployment Guide

Open Artifacts ships as a **single OCI container image** (`deploy/docker/Dockerfile`) containing the Effect API server, Preview Gateway, and static React Web UI.

## 1. DigitalOcean App Platform (Recommended Managed Setup)

1. Create a **DigitalOcean Spaces** bucket (e.g., `open-artifacts-bucket` in `nyc3`) and generate Spaces Access Keys.
2. Edit secrets in `deploy/digitalocean/app.yaml` (`SESSION_SECRET`, `PREVIEW_SIGNING_SECRET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `BOOTSTRAP_OWNER_PASSWORD`).
3. Deploy:
   ```bash
   doctl apps create --spec deploy/digitalocean/app.yaml
   ```
4. *(Recommended)* Attach two custom domains: `artifacts.yourdomain.com` (`PUBLIC_BASE_URL`) and `preview.yourdomain.com` (`PREVIEW_ORIGIN`) for cross-origin artifact isolation.

## 2. DigitalOcean Droplet / Any VPS (`docker compose`)

```bash
cd deploy/docker
cp .env.example .env # or export PUBLIC_BASE_URL, SESSION_SECRET, PREVIEW_SIGNING_SECRET, BOOTSTRAP_OWNER_PASSWORD
# Local Postgres + MinIO:
docker compose up -d
# With automatic Let's Encrypt TLS via Caddy:
docker compose --profile tls up -d
```

## 3. Swapping Cloud Providers (Zero Code Changes)

- **AWS S3 + RDS Postgres:** Set `STORAGE_DRIVER=s3`, omit `S3_ENDPOINT`, set `S3_REGION=us-east-1`, `S3_BUCKET=...`, `DB_DRIVER=postgres`, `DATABASE_URL=postgres://...`.
- **Cloudflare R2:** Set `STORAGE_DRIVER=s3`, `S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com`, `S3_REGION=auto`, `S3_BUCKET=...`.
- **Ultra-Light Single Container (SQLite + Local Volume):** Set `DB_DRIVER=sqlite`, `SQLITE_PATH=/data/db/artifacts.db`, `STORAGE_DRIVER=fs`, `FS_STORAGE_DIR=/data/blobs`.
- **Team OIDC Login (Authentik, Keycloak, Auth0, Google/GitHub):** Set `AUTH_MODE=hybrid`, `OIDC_ISSUER_URL=...`, `OIDC_CLIENT_ID=...`, `OIDC_CLIENT_SECRET=...`.
