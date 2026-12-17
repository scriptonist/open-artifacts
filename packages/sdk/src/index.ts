import { Data, Effect } from "effect";
import type {
  Artifact,
  ArtifactDetailResponse,
  ArtifactFormat,
  ArtifactVisibility,
  CreateArtifactRequest,
  CreateArtifactResponse,
  CreateShareRequest,
  PublishVersionRequest,
  ShareLink,
  UpdateArtifactRequest,
  VersionFilesResponse
} from "@open-artifacts/domain";

export class SdkHttpError extends Data.TaggedError("SdkHttpError")<{
  readonly status: number;
  readonly error: string;
  readonly message: string;
  readonly diagnostics?: ReadonlyArray<string>;
}> {}

export interface OpenArtifactsClientConfig {
  readonly baseUrl: string;
  readonly apiKey?: string;
}

export class OpenArtifactsClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;

  constructor(config: OpenArtifactsClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
  }

  private request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Effect.Effect<T, SdkHttpError> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/json"
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    return Effect.tryPromise({
      try: async () => {
        const res = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined
        });
        if (res.status === 204) {
          return undefined as T;
        }
        const text = await res.text();
        const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        if (!res.ok) {
          throw new SdkHttpError({
            status: res.status,
            error: String(json.error ?? "HttpError"),
            message: String(json.message ?? res.statusText),
            diagnostics: Array.isArray(json.diagnostics)
              ? (json.diagnostics as ReadonlyArray<string>)
              : undefined
          });
        }
        return json as T;
      },
      catch: (err) => {
        if (err instanceof SdkHttpError) return err;
        return new SdkHttpError({
          status: 0,
          error: "NetworkError",
          message: err instanceof Error ? err.message : String(err)
        });
      }
    });
  }

  createArtifact(input: CreateArtifactRequest) {
    return this.request<CreateArtifactResponse>("POST", "/api/v1/artifacts", input);
  }

  publishVersion(idOrSlug: string, input: PublishVersionRequest) {
    return this.request<CreateArtifactResponse>(
      "POST",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/versions`,
      input
    );
  }

  listArtifacts(params?: {
    readonly q?: string;
    readonly format?: ArtifactFormat;
    readonly visibility?: ArtifactVisibility;
    readonly tag?: string;
    readonly limit?: number;
  }) {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.format) qs.set("format", params.format);
    if (params?.visibility) qs.set("visibility", params.visibility);
    if (params?.tag) qs.set("tag", params.tag);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<{ readonly artifacts: ReadonlyArray<Artifact> }>(
      "GET",
      `/api/v1/artifacts${suffix}`
    ).pipe(Effect.map((r) => r.artifacts));
  }

  getArtifact(idOrSlug: string, version?: number) {
    const qs = version !== undefined ? `?v=${version}` : "";
    return this.request<ArtifactDetailResponse>(
      "GET",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}${qs}`
    );
  }

  updateArtifact(idOrSlug: string, input: UpdateArtifactRequest) {
    return this.request<{ readonly artifact: Artifact }>(
      "PATCH",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}`,
      input
    ).pipe(Effect.map((r) => r.artifact));
  }

  deleteArtifact(idOrSlug: string) {
    return this.request<void>("DELETE", `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}`);
  }

  getVersionFiles(idOrSlug: string, version: number) {
    return this.request<VersionFilesResponse>(
      "GET",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/versions/${version}/files`
    );
  }

  createShareLink(idOrSlug: string, input: CreateShareRequest) {
    return this.request<{ readonly share: ShareLink; readonly shareUrl: string }>(
      "POST",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares`,
      input
    );
  }

  listShareLinks(idOrSlug: string) {
    return this.request<{ readonly shares: ReadonlyArray<ShareLink> }>(
      "GET",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares`
    ).pipe(Effect.map((r) => r.shares));
  }

  revokeShareLink(idOrSlug: string, shareId: string) {
    return this.request<void>(
      "DELETE",
      `/api/v1/artifacts/${encodeURIComponent(idOrSlug)}/shares/${encodeURIComponent(shareId)}`
    );
  }
}

export function parseRelativeDurationToIso(input: string, nowMs = Date.now()): string {
  const trimmed = input.trim();
  const match = trimmed.match(/^(\d+)([smhdw])$/i);
  if (match && match[1] && match[2]) {
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    const mult: Record<string, number> = {
      s: 1000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
      w: 604_800_000
    };
    return new Date(nowMs + value * (mult[unit] ?? 86_400_000)).toISOString();
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  throw new Error(`Invalid duration or ISO date: "${input}" (use e.g. 7d, 24h, or ISO-8601)`);
}
