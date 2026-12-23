# Open Artifacts

An open-source, self-hostable, **cloud-agnostic** equivalent to Claude Artifacts for personal coding agents (`pi`, Claude Code, Codex, Cursor) and small teams — built with **TypeScript + Effect**.

## Highlights

- **5 Rich Artifact Formats:** Interactive single/multi-file `html`, server-compiled `react` (`.tsx`/`.jsx` in an isolated `esbuild` worker), `markdown` (GFM + KaTeX + Mermaid), `svg` (pan/zoom + background toggle), and `mermaid` (pan/zoom + SVG export).
- **Cloud-Agnostic Effect `Layer` Architecture:** Zero vendor lock-in. Swap storage (`STORAGE_DRIVER=s3|fs` -> DigitalOcean Spaces, AWS S3, Cloudflare R2, MinIO, Backblaze B2, or local disk), database (`DB_DRIVER=postgres|sqlite`), and auth (`AUTH_MODE=local|oidc|hybrid`) purely via environment variables.
- **First-Class Agent DX:** Typed REST API (OpenAPI 3.1), fast standalone **Rust `oa` CLI** (`cli/crates/oa-cli`), MCP Server (`@open-artifacts/mcp`, stdio + Streamable HTTP), and a portable Agent Skill (`skills/open-artifacts/SKILL.md`).
- **Defense-in-Depth Sandbox:** Dual-mode untrusted HTML/JS isolation via dedicated `PREVIEW_ORIGIN` or zero-DNS opaque-origin CSP sandbox iframes (strictly omitting `allow-same-origin`).
- **Formally Verified & E2E Tested:** Executable **Quint** formal specifications (`spec/formal/access_control.qnt`, `spec/formal/publish_protocol.qnt`), `effect/FastCheck` stateful model-based property tests, and Playwright E2E behavioral & XSS penetration suites.

## Kick-start with any coding agent

Paste this line into Claude Code, Codex, Cursor, `pi`, OpenCode, or another coding agent to install the skill, connect to your registry (or start a local Docker instance), and verify publishing:

```text
Install and set up Open Artifacts for me by following https://raw.githubusercontent.com/scriptonist/open-artifacts/main/skills/open-artifacts/references/setup.md
```

To install only the portable Agent Skill (`skills/open-artifacts/`):

```bash
npx skills add scriptonist/open-artifacts
```

## Quick Start (Zero-Config Local Dev)

```bash
pnpm install
pnpm run build
pnpm run dev
# Opens on http://localhost:3000 (SQLite + Local FS)
# Default owner: admin@localhost / changeme123
```

## Verification Commands

```bash
pnpm run formal:test      # Executable Quint formal unit tests
pnpm run formal:check     # 4,000 randomized formal invariant traces
pnpm run cli:check        # Rust fmt, clippy (-D warnings), proptest, wiremock & CLI black-box tests
pnpm run skills:check     # Validate Agent Skill frontmatter, links, kickstart URLs, MCP & CLI sync
pnpm run test:unit        # Domain & adapter conformance unit tests
pnpm run test:property    # Effect FastCheck stateful model-based + path fuzzing
pnpm run test:e2e         # API, OIDC, Rust CLI, MCP, Playwright UI & XSS sandbox tests
```

## Documentation

- [Architecture & Cloud Abstractions](docs/ARCHITECTURE.md)
- [Deployment Guide (DigitalOcean, AWS, R2, Droplet, SQLite)](docs/DEPLOYMENT.md)
- [Coding Agent Setup (`pi`, Claude Code, Codex)](docs/AGENT_SETUP.md)
- [Security Policy](SECURITY.md)

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you modify Open Artifacts and run it as a network service, you must make the modified source code available under the same license.
