import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Args, Command, Options } from "@effect/cli";
import { Console, Effect, Option, Schema } from "effect";
import {
  type ArtifactFormat,
  type ArtifactVisibility,
  type BundleFileInput,
  VersionNumber
} from "@open-artifacts/domain";
import { OpenArtifactsClient, parseRelativeDurationToIso } from "@open-artifacts/sdk";

interface CliConfig {
  readonly url: string;
  readonly apiKey: string;
}

function getConfigPath(): string {
  if (process.env.OA_CONFIG_PATH) return process.env.OA_CONFIG_PATH;
  return path.join(os.homedir(), ".config", "open-artifacts", "config.json");
}

async function readStoredConfig(): Promise<Partial<CliConfig>> {
  try {
    const raw = await fs.readFile(getConfigPath(), "utf8");
    return JSON.parse(raw) as Partial<CliConfig>;
  } catch {
    return {};
  }
}

async function writeStoredConfig(cfg: CliConfig): Promise<void> {
  const filePath = getConfigPath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

async function resolveClient(): Promise<OpenArtifactsClient> {
  const stored = await readStoredConfig();
  const baseUrl = process.env.OA_API_URL || stored.url;
  const apiKey = process.env.OA_API_KEY || stored.apiKey;
  if (!baseUrl || !apiKey) {
    throw new Error(
      "Missing Open Artifacts credentials. Run `oa login --url <url> --key <oa_live_...>` or set OA_API_URL and OA_API_KEY."
    );
  }
  return new OpenArtifactsClient({ baseUrl, apiKey });
}

const TEXT_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".json",
  ".svg",
  ".md",
  ".markdown",
  ".mmd",
  ".mermaid",
  ".txt",
  ".csv",
  ".xml"
]);

async function collectBundleFiles(targetPath: string): Promise<Array<BundleFileInput>> {
  const abs = path.resolve(targetPath);
  const stat = await fs.stat(abs);
  if (stat.isFile()) {
    const ext = path.extname(abs).toLowerCase();
    const isText = TEXT_EXTENSIONS.has(ext);
    const buf = await fs.readFile(abs);
    return [
      {
        path: path.basename(abs),
        content: isText ? buf.toString("utf8") : buf.toString("base64"),
        encoding: isText ? "utf8" : "base64"
      }
    ];
  }

  const out: Array<BundleFileInput> = [];
  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(abs, full).split(path.sep).join("/");
        const ext = path.extname(full).toLowerCase();
        const isText = TEXT_EXTENSIONS.has(ext);
        const buf = await fs.readFile(full);
        out.push({
          path: rel,
          content: isText ? buf.toString("utf8") : buf.toString("base64"),
          encoding: isText ? "utf8" : "base64"
        });
      }
    }
  }
  await walk(abs);
  return out;
}

function inferFormat(files: ReadonlyArray<BundleFileInput>): ArtifactFormat {
  const paths = files.map((f) => f.path.toLowerCase());
  if (paths.some((p) => p.endsWith(".tsx") || p.endsWith(".jsx"))) return "react";
  if (paths.some((p) => p.endsWith(".html") || p.endsWith(".htm"))) return "html";
  if (paths.some((p) => p.endsWith(".mmd") || p.endsWith(".mermaid"))) return "mermaid";
  if (paths.some((p) => p.endsWith(".svg"))) return "svg";
  if (paths.some((p) => p.endsWith(".md") || p.endsWith(".markdown"))) return "markdown";
  return "html";
}

// ==================== SUBCOMMANDS ====================

const loginCmd = Command.make(
  "login",
  {
    url: Options.text("url").pipe(Options.withDescription("Open Artifacts registry base URL")),
    key: Options.text("key").pipe(Options.withDescription("Scoped API key (oa_live_...)"))
  },
  ({ url, key }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => writeStoredConfig({ url: url.replace(/\/+$/, ""), apiKey: key }));
      yield* Console.log(`Saved Open Artifacts credentials to ${getConfigPath()}`);
    })
);

const pushCmd = Command.make(
  "push",
  {
    target: Args.text({ name: "path" }).pipe(Args.withDescription("File or directory to publish")),
    title: Options.text("title").pipe(Options.optional, Options.withDescription("Artifact title")),
    format: Options.text("format").pipe(
      Options.optional,
      Options.withDescription("html | react | markdown | svg | mermaid (auto-detected if omitted)")
    ),
    visibility: Options.text("visibility").pipe(
      Options.withDefault("unlisted"),
      Options.withDescription("private | unlisted | public")
    ),
    artifact: Options.text("artifact").pipe(
      Options.optional,
      Options.withDescription("Existing artifact ID or slug to push a new version to")
    ),
    description: Options.text("description").pipe(Options.optional),
    tags: Options.text("tags").pipe(Options.optional, Options.withDescription("Comma-separated tags")),
    expires: Options.text("expires").pipe(
      Options.optional,
      Options.withDescription("Share expiry (e.g. 7d, 24h, or ISO-8601)")
    ),
    passcode: Options.text("passcode").pipe(
      Options.optional,
      Options.withDescription("Optional passcode for default share link")
    ),
    json: Options.boolean("json").pipe(Options.withDefault(false))
  },
  (opts) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      const files = yield* Effect.promise(() => collectBundleFiles(opts.target));
      if (files.length === 0) {
        return yield* Effect.fail(new Error(`No files found at ${opts.target}`));
      }
      const tags = Option.isSome(opts.tags)
        ? opts.tags.value
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined;

      const existingId = Option.getOrUndefined(opts.artifact);
      let result;
      if (existingId) {
        result = yield* client.publishVersion(existingId, {
          title: Option.getOrUndefined(opts.title),
          description: Option.getOrUndefined(opts.description),
          visibility: opts.visibility as ArtifactVisibility,
          tags,
          files
        });
      } else {
        const format = (Option.getOrUndefined(opts.format) as ArtifactFormat | undefined) ?? inferFormat(files);
        const title = Option.getOrUndefined(opts.title) ?? path.basename(opts.target);
        const hasShareOpts = Option.isSome(opts.expires) || Option.isSome(opts.passcode);
        result = yield* client.createArtifact({
          title,
          format,
          visibility: opts.visibility as ArtifactVisibility,
          description: Option.getOrUndefined(opts.description),
          tags,
          files,
          share: hasShareOpts
            ? {
                expiresAt: Option.isSome(opts.expires)
                  ? parseRelativeDurationToIso(opts.expires.value)
                  : undefined,
                passcode: Option.getOrUndefined(opts.passcode)
              }
            : undefined
        });
      }

      if (opts.json) {
        yield* Console.log(JSON.stringify(result, null, 2));
      } else {
        yield* Console.log(`Published ${result.artifact.title} (${result.artifact.id}) v${result.version.versionNumber}`);
        yield* Console.log(`View URL:  ${result.viewUrl}`);
        if (result.shareUrl) {
          yield* Console.log(`Share URL: ${result.shareUrl}`);
        }
      }
    })
);

const listCmd = Command.make(
  "list",
  {
    query: Options.text("query").pipe(Options.optional),
    format: Options.text("format").pipe(Options.optional),
    json: Options.boolean("json").pipe(Options.withDefault(false))
  },
  (opts) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      const artifacts = yield* client.listArtifacts({
        q: Option.getOrUndefined(opts.query),
        format: Option.getOrUndefined(opts.format) as ArtifactFormat | undefined
      });
      if (opts.json) {
        yield* Console.log(JSON.stringify({ artifacts }, null, 2));
      } else if (artifacts.length === 0) {
        yield* Console.log("No artifacts found.");
      } else {
        for (const a of artifacts) {
          yield* Console.log(
            `${a.id}  v${a.latestVersion}  [${a.format}/${a.visibility}]  ${a.title}  (${a.slug})`
          );
        }
      }
    })
);

const versionsCmd = Command.make(
  "versions",
  {
    idOrSlug: Args.text({ name: "id-or-slug" }),
    json: Options.boolean("json").pipe(Options.withDefault(false))
  },
  ({ idOrSlug, json }) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      const detail = yield* client.getArtifact(idOrSlug);
      if (json) {
        yield* Console.log(JSON.stringify(detail.versions, null, 2));
      } else {
        for (const v of detail.versions) {
          yield* Console.log(`v${v.versionNumber}  ${v.createdAt}  ${v.totalBytes}B  ${v.contentHash.slice(0, 12)}`);
        }
      }
    })
);

const shareCmd = Command.make(
  "share",
  {
    idOrSlug: Args.text({ name: "id-or-slug" }),
    pin: Options.integer("pin").pipe(Options.optional, Options.withDescription("Pin share to specific version number")),
    expires: Options.text("expires").pipe(Options.optional, Options.withDescription("Expiry (e.g. 7d, 24h, ISO)")),
    passcode: Options.text("passcode").pipe(Options.optional),
    label: Options.text("label").pipe(Options.optional),
    json: Options.boolean("json").pipe(Options.withDefault(false))
  },
  (opts) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      const res = yield* client.createShareLink(opts.idOrSlug, {
        pinnedVersion: Option.isSome(opts.pin)
          ? Schema.decodeSync(VersionNumber)(opts.pin.value)
          : undefined,
        expiresAt: Option.isSome(opts.expires)
          ? parseRelativeDurationToIso(opts.expires.value)
          : undefined,
        passcode: Option.getOrUndefined(opts.passcode),
        label: Option.getOrUndefined(opts.label)
      });
      if (opts.json) {
        yield* Console.log(JSON.stringify(res, null, 2));
      } else {
        yield* Console.log(`Share ID:  ${res.share.id}`);
        yield* Console.log(`Share URL: ${res.shareUrl}`);
      }
    })
);

const revokeCmd = Command.make(
  "revoke",
  {
    idOrSlug: Args.text({ name: "id-or-slug" }),
    shareId: Args.text({ name: "share-id" })
  },
  ({ idOrSlug, shareId }) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      yield* client.revokeShareLink(idOrSlug, shareId);
      yield* Console.log(`Revoked share ${shareId}`);
    })
);

const deleteCmd = Command.make(
  "delete",
  {
    idOrSlug: Args.text({ name: "id-or-slug" })
  },
  ({ idOrSlug }) =>
    Effect.gen(function* () {
      const client = yield* Effect.promise(resolveClient);
      yield* client.deleteArtifact(idOrSlug);
      yield* Console.log(`Deleted artifact ${idOrSlug}`);
    })
);

export const oaCommand = Command.make("oa", {}, () =>
  Console.log("Open Artifacts CLI (oa). Run `oa --help` for commands.")
).pipe(
  Command.withSubcommands([
    loginCmd,
    pushCmd,
    listCmd,
    versionsCmd,
    shareCmd,
    revokeCmd,
    deleteCmd
  ])
);

export const runCli = Command.run(oaCommand, {
  name: "oa",
  version: "0.1.0"
});
