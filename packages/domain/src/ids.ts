import { Schema } from "effect";

export const ArtifactId = Schema.String.pipe(Schema.minLength(4), Schema.brand("ArtifactId"));
export type ArtifactId = typeof ArtifactId.Type;

export const VersionId = Schema.String.pipe(Schema.minLength(4), Schema.brand("VersionId"));
export type VersionId = typeof VersionId.Type;

export const ShareId = Schema.String.pipe(Schema.minLength(4), Schema.brand("ShareId"));
export type ShareId = typeof ShareId.Type;

export const ShareToken = Schema.String.pipe(Schema.minLength(12), Schema.brand("ShareToken"));
export type ShareToken = typeof ShareToken.Type;

export const ApiKeyId = Schema.String.pipe(Schema.minLength(4), Schema.brand("ApiKeyId"));
export type ApiKeyId = typeof ApiKeyId.Type;

export const UserId = Schema.String.pipe(Schema.minLength(4), Schema.brand("UserId"));
export type UserId = typeof UserId.Type;

export const SignedPreviewToken = Schema.String.pipe(
  Schema.minLength(16),
  Schema.brand("SignedPreviewToken")
);
export type SignedPreviewToken = typeof SignedPreviewToken.Type;

export const HashedSecret = Schema.String.pipe(
  Schema.minLength(16),
  Schema.brand("HashedSecret")
);
export type HashedSecret = typeof HashedSecret.Type;

export const Slug = Schema.String.pipe(
  Schema.pattern(/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/),
  Schema.brand("Slug")
);
export type Slug = typeof Slug.Type;

export const VersionNumber = Schema.Int.pipe(
  Schema.greaterThanOrEqualTo(1),
  Schema.brand("VersionNumber")
);
export type VersionNumber = typeof VersionNumber.Type;

/**
 * Normalizes and validates a relative path inside an artifact bundle.
 * Rejects traversal (".."), absolute paths, backslashes, null bytes,
 * Windows drive prefixes, control characters, and empty segments.
 */
export function normalizeSafeRelativePath(raw: string): string | null {
  if (raw.length === 0 || raw.length > 512) return null;
  if (raw.includes("\0") || raw.includes("\\") || raw.includes("..")) return null;
  // Reject any ASCII control characters
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  // Reject URL-encoded traversal attempts or schemes
  const lowered = raw.toLowerCase();
  if (lowered.includes("%2e") || lowered.includes("%2f") || lowered.includes("%5c")) {
    return null;
  }
  // Strip optional leading "./" before checking leading slash or Windows drive prefix
  let cleaned = raw;
  while (cleaned.startsWith("./")) {
    cleaned = cleaned.slice(2);
  }
  if (cleaned.length === 0 || cleaned.endsWith("/")) return null;

  // Reject leading slash or Windows drive prefix (e.g. C:foo or ./C:foo)
  if (cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;

  const segments = cleaned.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      return null;
    }
  }
  return segments.join("/");
}

export const SafeRelativePath = Schema.String.pipe(
  Schema.filter((s) => normalizeSafeRelativePath(s) === s, {
    message: () => "Invalid or unsafe relative path inside artifact bundle"
  }),
  Schema.brand("SafeRelativePath")
);
export type SafeRelativePath = typeof SafeRelativePath.Type;

export function toSlug(input: string, fallbackSuffix: string): Slug {
  const cleanSuffix =
    fallbackSuffix
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 12) || "01";
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const candidate = base.length >= 2 ? `${base}-${cleanSuffix}` : `artifact-${cleanSuffix}`;
  return Schema.decodeSync(Slug)(candidate.slice(0, 80).replace(/-+$/g, ""));
}
