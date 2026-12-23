# Open Artifacts HTTP API reference

Use this reference when neither the `open-artifacts` MCP server nor the `oa` CLI is available.

Required environment variables:

- `OA_API_URL`: Registry base URL with no trailing slash (for example `https://artifacts.example.com`).
- `OA_API_KEY`: Scoped bearer token (`oa_live_...`).

Fetch the full OpenAPI 3.1 schema directly from any running server:

```bash
curl -fsS "$OA_API_URL/api/v1/openapi.json"
```

## Verify authentication

```bash
curl -fsS -H "Authorization: Bearer $OA_API_KEY" "$OA_API_URL/api/v1/auth/me"
```

Expect `"authenticated": true` and the principal's `scopes`.

## Publish a new artifact (v1)

`POST /api/v1/artifacts`

Supported `format` values: `html`, `react`, `markdown`, `svg`, `mermaid`.
Supported `visibility` values: `unlisted` (default), `public`, `private`.

```bash
curl -fsS -X POST "$OA_API_URL/api/v1/artifacts" \
  -H "Authorization: Bearer $OA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Pipeline Diagram",
    "format": "mermaid",
    "visibility": "unlisted",
    "files": [
      {
        "path": "diagram.mmd",
        "content": "flowchart LR\n  A --> B\n"
      }
    ]
  }'
```

The response (`201`) includes `artifact.id`, `artifact.slug`, `version.versionNumber`, `viewUrl`, `shareUrl`, and `previewUrl`.

Optional fields on create: `slug`, `description`, `tags` (string array), `entryFile`, and `share` (`{ label, passcode, expiresAt, pinVersion }`). For binary files inside `files[]`, pass `"encoding": "base64"`.

## Publish the next version (v2+)

`POST /api/v1/artifacts/{idOrSlug}/versions`

```bash
curl -fsS -X POST "$OA_API_URL/api/v1/artifacts/art_xxx/versions" \
  -H "Authorization: Bearer $OA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "files": [
      {
        "path": "diagram.mmd",
        "content": "flowchart LR\n  A --> B --> C\n"
      }
    ]
  }'
```

Optional metadata updates on a new version: `title`, `description`, `visibility`, `tags`, `entryFile`.

## List, inspect, share, and delete

- List or search: `GET /api/v1/artifacts?q=<query>&format=<format>&visibility=<visibility>&tag=<tag>&limit=<n>`
- Get metadata and versions: `GET /api/v1/artifacts/{idOrSlug}`
- Inspect source files: `GET /api/v1/artifacts/{idOrSlug}/versions/{version}/files`
- Download version ZIP: `GET /api/v1/artifacts/{idOrSlug}/versions/{version}/download`
- Create share link: `POST /api/v1/artifacts/{idOrSlug}/shares` with JSON body `{ "label": "...", "pinnedVersion": 1, "expiresAt": "2026-12-31T00:00:00Z", "passcode": "min4chars" }`
- Revoke share link: `DELETE /api/v1/artifacts/{idOrSlug}/shares/{shareId}`
- Delete artifact: `DELETE /api/v1/artifacts/{idOrSlug}`

## Common HTTP status codes

- `400` or `413`: Invalid payload, unsafe path, or bundle over size or file limits.
- `401` or `403`: Missing, invalid, or under-scoped API key.
- `404` or `410`: Artifact or share not found, or share expired.
- `422`: React compile failure. Inspect `diagnostics[]` in the JSON body, fix the source, and retry.
