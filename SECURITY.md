# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub Security Advisories:

- https://github.com/scriptonist/open-artifacts/security/advisories/new

Include a clear description of the issue, reproduction steps or proof-of-concept, and the impact. You can expect an acknowledgement within 72 hours.

## Supported Versions

Security fixes are applied to the latest commit on `main` and the latest tagged release.

## Security Architecture Notes

- **HTML & React Artifacts:** Rendered inside sandboxed iframes served via short-lived HMAC-signed preview URLs (`/preview/<token>/...`). For strongest isolation in production, configure a dedicated `PREVIEW_ORIGIN` domain; otherwise Open Artifacts falls back to an opaque-origin CSP sandbox (omitting `allow-same-origin`).
- **SVG & Markdown Artifacts:** Sanitized on the client with `DOMPurify` before rendering, stripping `<script>`, event handlers, `javascript:` URLs, and `<foreignObject>`/`<iframe>` tags.
- **Production Secrets:** In `NODE_ENV=production`, the server refuses to start if `SESSION_SECRET`, `PREVIEW_SIGNING_SECRET`, or `BOOTSTRAP_OWNER_PASSWORD` (in `local`/`hybrid` auth modes) are unset or left at example placeholder values.
- **OIDC Scope:** OIDC login is designed for a trusted single-team identity provider with verified email addresses; authenticated OIDC users are provisioned as team `member`s who can read artifacts hosted on the instance.
