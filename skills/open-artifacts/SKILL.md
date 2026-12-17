---
name: open-artifacts
description: Publish, version, and share interactive HTML, React/JSX, Markdown, SVG, and Mermaid artifacts to your self-hosted Open Artifacts registry. Use when the user asks for an interactive visual, prototype, chart, diagram, or shareable web artifact.
---

# Open Artifacts Publishing Skill

Use this skill whenever a task benefits from a rich, live, shareable artifact (interactive HTML/CSS/JS, React/TSX widgets, Mermaid architecture diagrams, SVG illustrations, or formatted Markdown reports) hosted on the user's self-hosted **Open Artifacts** registry.

## 1. Choose the Best Format

| Format | When to Use | Entry File |
| :--- | :--- | :--- |
| `html` | Self-contained or multi-file HTML/CSS/JS interactive pages, canvas demos, calculators, dashboards | `index.html` |
| `react` | Interactive React 19 + TypeScript components (compiled server-side; allowlisted: `react`, `react-dom`, `lucide-react`, `recharts`, `clsx`, `tailwind-merge`, `@tanstack/react-table`) | `App.tsx` (default export) |
| `mermaid` | Flowcharts, sequence diagrams, ER diagrams, state machines | `diagram.mmd` |
| `svg` | Crisp vector illustrations, icons, technical schematics | `image.svg` |
| `markdown` | Rich technical reports, specs, tables, KaTeX math, and embedded Mermaid diagrams | `README.md` |

## 2. Publish via MCP (Preferred if Configured)

Call the `publish_artifact` MCP tool:
- Provide a clear `title`, `format`, `files: [{ path, content }]`, and `visibility` (`"unlisted"` by default so it's shareable via token link without public listing; use `"public"` or `"private"` if requested).
- On follow-up user edits ("change the colors", "add a filter"), **always** call `update_artifact` with the existing `artifactId` so versions stay cleanly grouped (`v1` -> `v2` -> `v3`).

## 3. Publish via the Rust `oa` CLI (Fast Native Binary — Great for `pi`, Codex, Shell Agents)

Ensure `OA_API_URL` and `OA_API_KEY` are configured (or `oa login` was run):

```bash
# Verify connection & credentials
oa doctor --json

# Publish a file or directory (respects .gitignore; prints JSON with id, viewUrl, shareUrl)
oa push ./dashboard.html --title "Latency Dashboard" --visibility unlisted --json

# Pipe directly from stdin without creating temporary files
printf 'flowchart LR\n  A --> B\n' | oa push - --format mermaid --title "Pipeline" --json

# Push v2 to an existing artifact
oa push ./dashboard.html --artifact art_xxx --json

# Pull an artifact version locally (safe ZIP extraction)
oa pull art_xxx --version 1 --out ./pulled

# Create a passcode-protected or expiring share link
oa share art_xxx --expires 7d --passcode mysecret --json
```

### Exit Codes
- `0`: Success
- `2`: Usage / validation error
- `3`: Missing credentials, invalid/revoked API key, or missing scope
- `4`: Artifact/share not found or expired
- `5`: Artifact compile error (check stderr / JSON `diagnostics[]` and fix source)
- `6`: Network / server error

## 4. Reporting Back to the User

Always present the user with:
- The clickable **Share URL** (for `unlisted`/`private` shares) or **View URL** (for `public` artifacts).
- The artifact ID and version number (`v1`, `v2`, ...) so follow-up iterations update the same artifact.
