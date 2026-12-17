export type ArtifactFormat = "html" | "react" | "markdown" | "svg" | "mermaid";
export type ArtifactVisibility = "private" | "unlisted" | "public";

export interface Artifact {
  id: string;
  slug: string;
  ownerId: string;
  title: string;
  description: string;
  format: ArtifactFormat;
  visibility: ArtifactVisibility;
  tags: string[];
  latestVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactVersion {
  id: string;
  artifactId: string;
  versionNumber: number;
  entryFile: string;
  contentHash: string;
  totalBytes: number;
  compileStatus: "ready" | "failed";
  createdAt: string;
}

export interface ShareLink {
  id: string;
  artifactId: string;
  pinnedVersion: number | null;
  token: string;
  label: string;
  hasPasscode: boolean;
  expiresAt: string | null;
  viewCount: number;
  revokedAt: string | null;
  createdAt: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface SourceFileView {
  path: string;
  contentType: string;
  bytes: number;
  content: string | null;
  isBinary: boolean;
}

export interface PublicConfig {
  authMode: "local" | "oidc" | "hybrid";
  oidcEnabled: boolean;
  previewOrigin: string | null;
  publicBaseUrl: string;
}

export interface AuthMe {
  authenticated: boolean;
  principal: {
    userId: string;
    email: string;
    role: string;
    kind: string;
    scopes: string[];
  } | null;
}

export interface ArtifactDetail {
  artifact: Artifact;
  versions: ArtifactVersion[];
  activeVersion: ArtifactVersion;
  previewToken: string;
  previewUrl: string;
  viewUrl: string;
}

export interface ResolvedShare {
  status: "unlocked" | "locked";
  share: ShareLink;
  artifact: Artifact | null;
  versions: ArtifactVersion[];
  activeVersion: ArtifactVersion | null;
  previewToken: string | null;
  previewUrl: string | null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly diagnostics?: string[]
  ) {
    super(message);
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {})
    }
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(data.message ?? res.statusText),
      Array.isArray(data.diagnostics) ? (data.diagnostics as string[]) : undefined
    );
  }
  return data as T;
}

export const api = {
  getConfig: () => req<PublicConfig>("/api/v1/config"),
  getMe: () => req<AuthMe>("/api/v1/auth/me"),
  login: (email: string, password: string) =>
    req<{ user: { id: string; email: string } }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    }),
  logout: () => req<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),
  listArtifacts: (params?: { q?: string; format?: string; visibility?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.format) qs.set("format", params.format);
    if (params?.visibility) qs.set("visibility", params.visibility);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return req<{ artifacts: Artifact[] }>(`/api/v1/artifacts${suffix}`);
  },
  createArtifact: (payload: {
    title: string;
    format: ArtifactFormat;
    visibility: ArtifactVisibility;
    description?: string;
    tags?: string[];
    files: Array<{ path: string; content: string; encoding?: "utf8" | "base64" }>;
  }) =>
    req<{ artifact: Artifact; version: ArtifactVersion; viewUrl: string; shareUrl: string | null }>(
      "/api/v1/artifacts",
      { method: "POST", body: JSON.stringify(payload) }
    ),
  deleteArtifact: (id: string) =>
    req<void>(`/api/v1/artifacts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getArtifactDetail: (idOrSlug: string, version?: number) =>
    req<ArtifactDetail>(
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}${version ? `?v=${version}` : ""}`
    ),
  getVersionFiles: (idOrSlug: string, version: number, shareToken?: string) => {
    const qs = shareToken ? `?shareToken=${encodeURIComponent(shareToken)}` : "";
    return req<{ files: SourceFileView[]; entryFile: string }>(
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/versions/${version}/files${qs}`
    );
  },
  listShares: (idOrSlug: string) =>
    req<{ shares: ShareLink[] }>(`/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares`),
  createShare: (
    idOrSlug: string,
    payload: { label?: string; pinnedVersion?: number; passcode?: string; expiresAt?: string }
  ) =>
    req<{ share: ShareLink; shareUrl: string }>(
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  revokeShare: (idOrSlug: string, shareId: string) =>
    req<void>(
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares/${encodeURIComponent(shareId)}`,
      { method: "DELETE" }
    ),
  resolveShare: (token: string) =>
    req<ResolvedShare>(`/api/v1/shares/${encodeURIComponent(token)}/resolve`),
  unlockShare: (token: string, passcode: string) =>
    req<{ unlocked: boolean }>(`/api/v1/shares/${encodeURIComponent(token)}/unlock`, {
      method: "POST",
      body: JSON.stringify({ passcode })
    }),
  listApiKeys: () => req<{ apiKeys: ApiKeyItem[] }>("/api/v1/api-keys"),
  mintApiKey: (name: string, scopes: string[]) =>
    req<{ apiKey: ApiKeyItem; plaintextKey: string }>("/api/v1/api-keys", {
      method: "POST",
      body: JSON.stringify({ name, scopes })
    }),
  revokeApiKey: (id: string) =>
    req<void>(`/api/v1/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" })
};
