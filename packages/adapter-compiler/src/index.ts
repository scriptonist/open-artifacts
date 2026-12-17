import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { Effect, Layer, Schema } from "effect";
import {
  ArtifactCompiler,
  type ArtifactCompilerShape,
  type CompiledBundle,
  type PreparedFile
} from "@open-artifacts/core";
import {
  type ArtifactFormat,
  CompileError,
  type ManifestFileEntry,
  PayloadTooLargeError,
  SafeRelativePath,
  ValidationError,
  normalizeSafeRelativePath
} from "@open-artifacts/domain";
import { inferContentType, sha256Hex } from "./mime.js";

export interface CompilerConfig {
  readonly maxUploadBytes?: number;
  readonly maxFilesPerBundle?: number;
  readonly compilerTimeoutMs?: number;
}

const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB
const DEFAULT_MAX_FILES = 200;
const DEFAULT_TIMEOUT_MS = 10_000;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildReactIndexHtml(title: string, hasCss: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body, #root { margin: 0; padding: 0; min-height: 100%; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  </style>
  ${hasCss ? '<link rel="stylesheet" href="./app.css" />' : ""}
</head>
<body>
  <div id="root"></div>
  <script src="./app.js"></script>
</body>
</html>`;
}

function resolveWorkerScript(): { readonly path: string; readonly execArgv?: string[] } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const jsWorker = path.join(here, "worker.js");
  if (fs.existsSync(jsWorker)) {
    return { path: jsWorker };
  }
  // When running from TS source under vitest/tsx
  const tsWorker = path.join(here, "worker.ts");
  return { path: tsWorker, execArgv: ["--import", "tsx"] };
}

interface WorkerResponse {
  readonly ok: boolean;
  readonly js?: string;
  readonly css?: string;
  readonly warnings?: ReadonlyArray<string>;
  readonly message?: string;
  readonly diagnostics?: ReadonlyArray<string>;
}

function compileReactInWorker(
  entryFile: string,
  files: Record<string, string>,
  title: string,
  timeoutMs: number
): Effect.Effect<{ readonly js: string; readonly css: string; readonly warnings: ReadonlyArray<string> }, CompileError> {
  return Effect.async((resume) => {
    const workerSpec = resolveWorkerScript();
    const worker = new Worker(workerSpec.path, {
      workerData: { entryFile, files, title },
      ...(workerSpec.execArgv ? { execArgv: workerSpec.execArgv } : {})
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        void worker.terminate();
        resume(
          Effect.fail(
            new CompileError({
              message: `React compilation exceeded timeout (${timeoutMs}ms)`,
              diagnostics: [`Compilation timed out after ${timeoutMs}ms`]
            })
          )
        );
      }
    }, timeoutMs);

    worker.on("message", (msg: WorkerResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (msg.ok && msg.js !== undefined) {
        resume(
          Effect.succeed({
            js: msg.js,
            css: msg.css ?? "",
            warnings: msg.warnings ?? []
          })
        );
      } else {
        resume(
          Effect.fail(
            new CompileError({
              message: msg.message ?? "React compilation failed",
              diagnostics: msg.diagnostics ?? []
            })
          )
        );
      }
    });

    worker.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(
        Effect.fail(
          new CompileError({
            message: err.message || "Compiler worker crashed",
            diagnostics: [err.message]
          })
        )
      );
    });

    worker.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(
        Effect.fail(
          new CompileError({
            message: `Compiler worker exited unexpectedly with code ${code}`,
            diagnostics: [`Worker exit code ${code}`]
          })
        )
      );
    });
  });
}

function pickEntryFile(
  format: ArtifactFormat,
  files: ReadonlyArray<PreparedFile>,
  requested?: string
): Effect.Effect<SafeRelativePath, ValidationError> {
  if (requested) {
    const normalized = normalizeSafeRelativePath(requested);
    if (!normalized) {
      return Effect.fail(new ValidationError({ message: `Invalid entryFile "${requested}"`, field: "entryFile" }));
    }
    const found = files.find((f) => f.path === normalized);
    if (!found) {
      return Effect.fail(new ValidationError({ message: `entryFile "${normalized}" not found in bundle`, field: "entryFile" }));
    }
    return Effect.succeed(found.path);
  }

  const preferredByFormat: Record<ArtifactFormat, ReadonlyArray<string>> = {
    html: ["index.html", "index.htm"],
    react: ["App.tsx", "index.tsx", "App.jsx", "index.jsx", "main.tsx"],
    markdown: ["README.md", "index.md", "document.md"],
    svg: ["image.svg", "diagram.svg", "index.svg"],
    mermaid: ["diagram.mmd", "index.mmd", "diagram.mermaid"]
  };

  for (const candidate of preferredByFormat[format]) {
    const hit = files.find((f) => f.path.toLowerCase() === candidate.toLowerCase());
    if (hit) return Effect.succeed(hit.path);
  }

  const extHints: Record<ArtifactFormat, ReadonlyArray<string>> = {
    html: [".html", ".htm"],
    react: [".tsx", ".jsx", ".ts", ".js"],
    markdown: [".md", ".markdown"],
    svg: [".svg"],
    mermaid: [".mmd", ".mermaid", ".txt"]
  };
  for (const f of files) {
    const lower = f.path.toLowerCase();
    if (extHints[format].some((e) => lower.endsWith(e))) {
      return Effect.succeed(f.path);
    }
  }

  if (files[0]) {
    return Effect.succeed(files[0].path);
  }
  return Effect.fail(new ValidationError({ message: "Bundle must contain at least one file", field: "files" }));
}

function toManifest(files: ReadonlyArray<PreparedFile>): ReadonlyArray<ManifestFileEntry> {
  return files.map((f) => ({
    path: f.path,
    bytes: f.data.byteLength,
    sha256: f.sha256,
    contentType: f.contentType
  }));
}

export function makeArtifactCompiler(config: CompilerConfig = {}): ArtifactCompilerShape {
  const maxUploadBytes = config.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const maxFiles = config.maxFilesPerBundle ?? DEFAULT_MAX_FILES;
  const timeoutMs = config.compilerTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    compile: (input) =>
      Effect.gen(function* () {
        if (input.files.length === 0) {
          return yield* Effect.fail(new ValidationError({ message: "At least one file is required", field: "files" }));
        }
        if (input.files.length > maxFiles) {
          return yield* Effect.fail(
            new ValidationError({ message: `Bundle exceeds maximum file count (${maxFiles})`, field: "files" })
          );
        }

        const seen = new Set<string>();
        const sourceFiles: Array<PreparedFile> = [];
        let totalBytes = 0;

        for (const raw of input.files) {
          const normalized = normalizeSafeRelativePath(raw.path);
          if (!normalized) {
            return yield* Effect.fail(
              new ValidationError({ message: `Unsafe or invalid file path: "${raw.path}"`, field: "files" })
            );
          }
          if (seen.has(normalized)) {
            return yield* Effect.fail(
              new ValidationError({ message: `Duplicate file path: "${normalized}"`, field: "files" })
            );
          }
          seen.add(normalized);

          const bytes =
            raw.encoding === "base64"
              ? new Uint8Array(Buffer.from(raw.content, "base64"))
              : new TextEncoder().encode(raw.content);

          totalBytes += bytes.byteLength;
          if (totalBytes > maxUploadBytes) {
            return yield* Effect.fail(
              new PayloadTooLargeError({
                message: `Bundle size exceeds limit of ${maxUploadBytes} bytes`,
                maxBytes: maxUploadBytes
              })
            );
          }

          sourceFiles.push({
            path: Schema.decodeSync(SafeRelativePath)(normalized),
            data: bytes,
            contentType: inferContentType(normalized, raw.contentType),
            sha256: sha256Hex(bytes)
          });
        }

        const selectedEntry = yield* pickEntryFile(input.format, sourceFiles, input.entryFile);

        let distFiles: ReadonlyArray<PreparedFile> = sourceFiles;
        let distEntry: SafeRelativePath = selectedEntry;
        let compileLog: string | null = null;

        if (input.format === "react") {
          const virtualTextFiles: Record<string, string> = {};
          for (const f of sourceFiles) {
            virtualTextFiles[f.path] = new TextDecoder().decode(f.data);
          }

          const compiled = yield* compileReactInWorker(
            selectedEntry,
            virtualTextFiles,
            input.title ?? "React Artifact",
            timeoutMs
          );

          const jsBytes = new TextEncoder().encode(compiled.js);
          const hasCss = compiled.css.trim().length > 0;
          const htmlStr = buildReactIndexHtml(input.title ?? "React Artifact", hasCss);
          const htmlBytes = new TextEncoder().encode(htmlStr);

          const builtDist: Array<PreparedFile> = [
            {
              path: Schema.decodeSync(SafeRelativePath)("index.html"),
              data: htmlBytes,
              contentType: "text/html; charset=utf-8",
              sha256: sha256Hex(htmlBytes)
            },
            {
              path: Schema.decodeSync(SafeRelativePath)("app.js"),
              data: jsBytes,
              contentType: "application/javascript; charset=utf-8",
              sha256: sha256Hex(jsBytes)
            }
          ];

          if (hasCss) {
            const cssBytes = new TextEncoder().encode(compiled.css);
            builtDist.push({
              path: Schema.decodeSync(SafeRelativePath)("app.css"),
              data: cssBytes,
              contentType: "text/css; charset=utf-8",
              sha256: sha256Hex(cssBytes)
            });
          }

          // Preserve non-source static assets (images, json, fonts) alongside compiled app
          for (const f of sourceFiles) {
            const lower = f.path.toLowerCase();
            if (
              !lower.endsWith(".tsx") &&
              !lower.endsWith(".ts") &&
              !lower.endsWith(".jsx") &&
              !lower.endsWith(".js") &&
              f.path !== "index.html" &&
              f.path !== "app.js" &&
              f.path !== "app.css"
            ) {
              builtDist.push(f);
            }
          }

          distFiles = builtDist;
          distEntry = Schema.decodeSync(SafeRelativePath)("index.html");
          compileLog = compiled.warnings.length > 0 ? compiled.warnings.join("\n") : null;
        }

        const manifest = toManifest(sourceFiles);
        const distManifest = toManifest(distFiles);
        const contentHash = sha256Hex(
          JSON.stringify(
            manifest
              .slice()
              .sort((a, b) => a.path.localeCompare(b.path))
              .map((m) => `${m.path}:${m.sha256}`)
          )
        );

        const result: CompiledBundle = {
          entryFile: distEntry,
          sourceFiles,
          distFiles,
          manifest,
          distManifest,
          contentHash,
          totalBytes,
          compileLog
        };
        return result;
      })
  };
}

export const EsbuildCompilerLive = (config?: CompilerConfig) =>
  Layer.succeed(ArtifactCompiler, makeArtifactCompiler(config));
