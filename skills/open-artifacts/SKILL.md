---
name: open-artifacts
description: Publish, version, share, pull, or set up interactive HTML, React/TSX, Markdown, SVG, and Mermaid artifacts on a self-hosted Open Artifacts registry. Use when the user asks for an interactive visual, prototype, chart, diagram, formatted report, live share link, or to connect an agent to Open Artifacts.
license: AGPL-3.0-only
---

# Open Artifacts

Publish rich, versioned, shareable artifacts to the user's self-hosted Open Artifacts registry.

If the user asks to install or set up Open Artifacts, or if neither MCP nor `oa` is configured with valid credentials, read [`references/setup.md`](references/setup.md) first.

## 1. Pick the format

| Format | Use for | Default entry file |
| :--- | :--- | :--- |
| `html` | Single or multi-file HTML, CSS, and JS pages, demos, calculators, dashboards | `index.html` |
| `react` | Interactive React 19 and TypeScript components compiled on the server | `App.tsx` (default or `App` export) |
| `mermaid` | Flowcharts, sequence diagrams, ER diagrams, state machines | `diagram.mmd` |
| `svg` | Vector illustrations, icons, technical schematics | `image.svg` |
| `markdown` | Reports, specs, GFM tables, KaTeX math, embedded Mermaid | `README.md` |

React allowlisted imports: `react`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `react-dom`, `react-dom/client`, `lucide-react`, `recharts`, `clsx`, `tailwind-merge`, `@tanstack/react-table`. Use relative imports for extra files in the same bundle. Do not import `node:` built-ins or unallowlisted npm packages.

Bundle limits default to 200 files and 25 MiB per upload.

## 2. Publish and iterate

Pick the first transport available in the current environment:

1. **MCP tools** (preferred when the `open-artifacts` MCP server is connected).
2. **`oa` CLI** (preferred in shell environments when `oa` is on `PATH`).
3. **HTTP API** (zero-install fallback with `curl`; read [`references/api.md`](references/api.md)).

Default `visibility` to `"unlisted"` so the artifact gets a shareable link without appearing in public listings. Use `"public"` or `"private"` only when the user asks for it.

On every follow-up edit to an existing artifact ("change the colors", "add a filter"), publish a new version against the existing `artifactId` instead of creating a duplicate artifact.

### MCP tools

- Create v1: `publish_artifact` (`title`, `format`, `files: [{ path, content }]`, `visibility`, optional `description`, `tags`, `expiresIn`, `passcode`).
- Publish v2+: `update_artifact` (`artifactId`, `files`, optional `title`, `description`, `visibility`).
- Inspect: `list_artifacts`, `get_artifact`.
- Manage shares: `create_share_link` (`artifactId`, optional `pinnedVersion`, `expiresIn`, `passcode`, `label`), `revoke_share_link`.
- Remove: `delete_artifact`.

### `oa` CLI

Run `oa --help` or `oa <subcommand> --help` for full flags. Pass `--json` so output is structured and easy to parse.

```bash
# Verify server reachability and credentials
oa doctor --json

# Publish a file or directory (respects .gitignore by default)
oa push ./dashboard.html --title "Latency Dashboard" --visibility unlisted --json

# Publish from stdin without creating temporary files
printf 'flowchart LR\n  A --> B\n' | oa push - --format mermaid --title "Pipeline" --json

# Publish the next version (v2+) to an existing artifact
oa push ./dashboard.html --artifact art_xxx --json

# Pull a version locally (ZIP download with safe extraction)
oa pull art_xxx --version 1 --out ./pulled --json

# Create a version-pinned, expiring, or passcode-protected share link
oa share art_xxx --expires 7d --passcode mysecret --json

# List, inspect, revoke shares, or delete
oa list --json
oa get art_xxx --json
oa versions art_xxx --json
oa shares art_xxx --json
oa revoke art_xxx shr_xxx --json
oa delete art_xxx --yes --json
```

### Handling CLI exit codes

- `0`: Success.
- `2`: Usage or validation error. Fix flags, file paths, or bundle limits and retry.
- `3`: Missing credentials, invalid or revoked API key, or missing scope. Read [`references/setup.md`](references/setup.md) to re-authenticate.
- `4`: Artifact or share not found, or share expired.
- `5`: React compile error (`422`). Read `diagnostics[]` in the error output, fix the source, and push again.
- `6`: Network or server error. Run `oa doctor --json` to inspect health and readiness.

## 3. Report back to the user

Do not finish until the publish call succeeds and you return all three items:

- The clickable **Share URL** (`shareUrl` for `unlisted` or `private` shares) or **View URL** (`viewUrl` for `public` artifacts).
- The artifact ID (or slug) and version number (`v1`, `v2`, and so on) so follow-up turns update the same artifact.
- Any share constraints applied (expiry, passcode protection, or pinned version).
