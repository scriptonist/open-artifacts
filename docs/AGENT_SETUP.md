# Personal Coding Agent Setup

## 0. One-line agent kickstart

Paste this instruction into Claude Code, Codex, Cursor, `pi`, OpenCode, or another coding agent to have it install the skill, configure your client, and verify publishing:

```text
Install and set up Open Artifacts for me by following https://raw.githubusercontent.com/scriptonist/open-artifacts/main/skills/open-artifacts/references/setup.md
```

If you already have a running registry URL, append `and connect it to https://artifacts.yourdomain.com`.

## 1. Mint a Scoped API Key

Sign in to your Open Artifacts dashboard -> **API Keys & Agents** -> create a key (e.g. `pi-agent`). Copy the `oa_live_...` key once.

## 2. Rust `oa` CLI Setup (`pi`, Codex, Shell Agents)

Install the standalone Rust binary (zero Node.js runtime dependency):

```bash
# From source in this repo:
cargo install --path cli/crates/oa-cli

# Or download a prebuilt static binary from GitHub Releases (cli-v*)
```

Authenticate and verify:

```bash
# Save credentials securely (0600 permissions) without leaking key in shell history:
printf '%s' 'oa_live_YOUR_KEY' | oa login --url https://artifacts.yourdomain.com --key-stdin

# Check health, readiness, auth, and latency:
oa doctor
oa whoami

# Publish a file, directory (.gitignore-aware), or stdin pipe:
oa push ./dashboard.html --title "Latency Dashboard" --visibility unlisted --json
cat App.tsx | oa push - --format react --title "Interactive Chart" --json

# Push v2 to an existing artifact:
oa push ./dashboard.html --artifact art_xxx --json

# Pull a version locally (ZIP download + zip-slip-safe extraction):
oa pull art_xxx --version 1 --out ./dashboard-v1

# Create a passcode-protected, expiring share link:
oa share art_xxx --expires 7d --passcode team-only --json

# Generate shell completions:
oa completions zsh > ~/.zfunc/_oa
```

### Stable Exit Codes
- `0` — Success
- `2` — Usage / validation error
- `3` — Authentication / permission error (`401`/`403`)
- `4` — Resource not found or expired (`404`/`410`)
- `5` — Artifact compile error (`422`, prints `diagnostics[]`)
- `6` — Network / server error

## 3. MCP Server Setup (Claude Code, Cursor, `pi` MCP)

Build the workspace once (`pnpm install && pnpm run build`), then point your MCP client at the built stdio binary:

```json
{
  "mcpServers": {
    "open-artifacts": {
      "command": "node",
      "args": ["/path/to/open-artifacts/packages/mcp/dist/bin.js"],
      "env": {
        "OA_API_URL": "https://artifacts.yourdomain.com",
        "OA_API_KEY": "oa_live_..."
      }
    }
  }
}
```

## 4. Portable Agent Skill

Install the skill with `npx`:

```bash
npx skills add scriptonist/open-artifacts
```

Or copy the full `skills/open-artifacts/` directory (including `references/`) into your agent's skills directory, for example `~/.agents/skills/open-artifacts/`, `~/.claude/skills/open-artifacts/`, or `~/.cursor/skills/open-artifacts/`.
