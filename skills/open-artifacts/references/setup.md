# Open Artifacts agent setup

Follow these steps in order to install the `open-artifacts` skill, connect this agent to an Open Artifacts registry, and verify publishing end-to-end.

## 1. Install the `open-artifacts` skill

Run the cross-agent installer if `npx` is available:

```bash
npx skills add scriptonist/open-artifacts
```

If `npx` is unavailable or fails, download the skill folder directly into your agent's skills directory:

- Codex, OpenCode, Pi, Antigravity, generic agents: `~/.agents/skills/open-artifacts/`
- Claude Code: `~/.claude/skills/open-artifacts/`
- Cursor: `~/.cursor/skills/open-artifacts/`

Use a project-local directory (`.agents/skills/open-artifacts/`, `.claude/skills/open-artifacts/`, or `.cursor/skills/open-artifacts/`) if the user asks for project scope.

```bash
SKILL_DIR="${SKILL_DIR:-$HOME/.agents/skills/open-artifacts}"
mkdir -p "$SKILL_DIR/references"
BASE="https://raw.githubusercontent.com/scriptonist/open-artifacts/main/skills/open-artifacts"
curl -fsSL "$BASE/SKILL.md" -o "$SKILL_DIR/SKILL.md"
curl -fsSL "$BASE/references/setup.md" -o "$SKILL_DIR/references/setup.md"
curl -fsSL "$BASE/references/api.md" -o "$SKILL_DIR/references/api.md"
```

Done when `SKILL.md`, `references/setup.md`, and `references/api.md` exist in the target skills folder.

## 2. Confirm a running Open Artifacts registry

If the user did not supply a registry URL, ask for it before continuing.

Verify the server responds:

```bash
curl -fsS "<REGISTRY_URL>/healthz"
```

Expected response: `{"status":"ok"}`.

### If the user does not have an instance yet

Offer the single-container Docker setup (SQLite plus local volume) for immediate local use. The container runs with `NODE_ENV=production` and requires strong secrets:

```bash
SESSION_SECRET=$(openssl rand -hex 32)
PREVIEW_SIGNING_SECRET=$(openssl rand -hex 32)
BOOTSTRAP_OWNER_PASSWORD=$(openssl rand -base64 18)

docker run -d --name open-artifacts -p 3000:3000 \
  -v open-artifacts-data:/data \
  -e PUBLIC_BASE_URL=http://localhost:3000 \
  -e DB_DRIVER=sqlite \
  -e SQLITE_PATH=/data/db/artifacts.db \
  -e STORAGE_DRIVER=fs \
  -e FS_STORAGE_DIR=/data/blobs \
  -e SESSION_SECRET="$SESSION_SECRET" \
  -e PREVIEW_SIGNING_SECRET="$PREVIEW_SIGNING_SECRET" \
  -e BOOTSTRAP_OWNER_EMAIL="admin@localhost" \
  -e BOOTSTRAP_OWNER_PASSWORD="$BOOTSTRAP_OWNER_PASSWORD" \
  ghcr.io/scriptonist/open-artifacts:latest
```

Print the generated `BOOTSTRAP_OWNER_EMAIL` and `BOOTSTRAP_OWNER_PASSWORD` once so the user can sign in at `http://localhost:3000`. For production deployments (DigitalOcean, AWS S3, Cloudflare R2, Postgres, OIDC, TLS), direct the user to `docs/DEPLOYMENT.md` in `scriptonist/open-artifacts`.

Done when `<REGISTRY_URL>/healthz` returns `{"status":"ok"}`.

## 3. Set up a client transport

Choose the best transport for the user's environment.

### Rust `oa` CLI (recommended for shell-capable agents)

Check if `oa` is already installed:

```bash
command -v oa && oa --version
```

If missing, install it using one of these two methods:

1. Download a prebuilt static binary for the host OS and architecture from `https://github.com/scriptonist/open-artifacts/releases` (tags `cli-v*`), extract `oa`, and place it on `PATH`.
2. Build from source if Rust (`>= 1.85`) is installed:

```bash
git clone --depth 1 https://github.com/scriptonist/open-artifacts.git /tmp/open-artifacts
cargo install --path /tmp/open-artifacts/cli/crates/oa-cli
rm -rf /tmp/open-artifacts
```

### MCP server (Claude Code, Cursor, and MCP-enabled agents)

The MCP server (`@open-artifacts/mcp`) runs from a built local checkout of the repository:

```bash
git clone https://github.com/scriptonist/open-artifacts.git ~/open-artifacts
cd ~/open-artifacts && pnpm install && pnpm run build
```

Add the stdio server to the agent's MCP configuration:

```json
{
  "mcpServers": {
    "open-artifacts": {
      "command": "node",
      "args": ["/absolute/path/to/open-artifacts/packages/mcp/dist/bin.js"],
      "env": {
        "OA_API_URL": "<REGISTRY_URL>",
        "OA_API_KEY": "<OA_LIVE_API_KEY>"
      }
    }
  }
}
```

### Zero-install HTTP API

If neither `oa` nor MCP can be installed, use `curl` with `OA_API_URL` and `OA_API_KEY`. See [`api.md`](api.md) for the exact endpoints and payloads.

## 4. Mint an API key and authenticate

Guide the user to mint a scoped key in the web UI:

1. Open `<REGISTRY_URL>` and sign in.
2. Open **API Keys & Agents**.
3. Enter a label (for example `claude-code`, `codex`, or `pi-agent`) and click **Create Key**.
4. Copy the `oa_live_...` key once.

Keep the API key out of committed files and shell history.

For the `oa` CLI, ask the user to run:

```bash
printf '%s' 'oa_live_YOUR_KEY' | oa login --url <REGISTRY_URL> --key-stdin
```

`oa login` verifies the key against `/api/v1/auth/me` and saves credentials with `0600` permissions in the OS config directory (`open-artifacts/config.json`). Override at any time with `OA_API_URL`, `OA_API_KEY`, or `OA_CONFIG_PATH`.

For MCP or HTTP API usage, store `OA_API_URL` and `OA_API_KEY` in the MCP config or local shell profile.

## 5. Verify end-to-end

Run the verification check for the chosen transport:

- With `oa` CLI:

```bash
oa doctor --json
```

Confirm `"ok": true` and `"authenticated": true`.

- With HTTP API:

```bash
curl -fsS -H "Authorization: Bearer $OA_API_KEY" "$OA_API_URL/api/v1/auth/me"
```

Confirm `"authenticated": true`.

Publish a small Mermaid smoke test to prove the full loop works, then return the clickable `shareUrl`, artifact ID, and version number to the user:

```bash
printf 'flowchart LR\n  Agent --> OpenArtifacts["Open Artifacts"]\n' \
  | oa push - --format mermaid --title "Agent Setup Smoke Test" --visibility unlisted --json
```

Done when authentication passes and the user receives a live clickable Share URL.
