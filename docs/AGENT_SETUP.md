# Personal Coding Agent Setup

## 1. Mint a Scoped API Key

Sign in to your Open Artifacts dashboard -> **API Keys & Agents** -> create a key (e.g. `pi-agent`). Copy the `oa_live_...` key once.

## 2. CLI Setup (`pi`, Codex, Shell Agents)

```bash
oa login --url https://artifacts.yourdomain.com --key oa_live_...

# Publish an HTML or React artifact
oa push ./dashboard.html --title "Latency Dashboard" --visibility unlisted --json

# Push v2 to an existing artifact
oa push ./dashboard.html --artifact art_xxx --json

# Create a passcode-protected, expiring share link
oa share art_xxx --expires 7d --passcode team-only --json
```

## 3. MCP Server Setup (Claude Code, Cursor, `pi` MCP)

```json
{
  "mcpServers": {
    "open-artifacts": {
      "command": "npx",
      "args": ["@open-artifacts/mcp"],
      "env": {
        "OA_API_URL": "https://artifacts.yourdomain.com",
        "OA_API_KEY": "oa_live_..."
      }
    }
  }
}
```

## 4. Portable Agent Skill

Copy `skills/open-artifacts/SKILL.md` into your agent's skills directory (e.g., `~/.agents/skills/open-artifacts/SKILL.md` or `.claude/skills/open-artifacts/SKILL.md`).
