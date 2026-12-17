import { createRequire } from "node:module";
import * as path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import * as esbuild from "esbuild";

const ALLOWLISTED_PACKAGES = new Set([
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "lucide-react",
  "recharts",
  "clsx",
  "tailwind-merge",
  "@tanstack/react-table"
]);

interface WorkerInput {
  readonly entryFile: string;
  readonly files: Record<string, string>; // virtual path -> utf8 source
  readonly title: string;
}

const require = createRequire(import.meta.url);

function resolveAllowlisted(specifier: string): string | null {
  if (!ALLOWLISTED_PACKAGES.has(specifier)) return null;
  try {
    return require.resolve(specifier);
  } catch {
    return null;
  }
}

function resolveVirtualPath(fromFile: string, rel: string, files: Record<string, string>): string | null {
  const baseDir = fromFile === "__oa_bootstrap__.tsx" ? "" : path.posix.dirname(fromFile);
  const raw = baseDir && baseDir !== "." ? path.posix.join(baseDir, rel) : path.posix.normalize(rel);
  const cleaned = raw.replace(/^\.\//, "");
  const candidates = [
    cleaned,
    `${cleaned}.tsx`,
    `${cleaned}.ts`,
    `${cleaned}.jsx`,
    `${cleaned}.js`,
    `${cleaned}.css`,
    `${cleaned}.json`,
    `${cleaned}/index.tsx`,
    `${cleaned}/index.ts`,
    `${cleaned}/index.jsx`,
    `${cleaned}/index.js`
  ];
  for (const c of candidates) {
    if (Object.prototype.hasOwnProperty.call(files, c)) {
      return c;
    }
  }
  return null;
}

function loaderForPath(p: string): esbuild.Loader {
  const ext = path.posix.extname(p).toLowerCase();
  if (ext === ".tsx") return "tsx";
  if (ext === ".ts") return "ts";
  if (ext === ".jsx") return "jsx";
  if (ext === ".css") return "css";
  if (ext === ".json") return "json";
  return "js";
}

async function run() {
  const input = workerData as WorkerInput;
  const bootstrapSource = `
import React from "react";
import { createRoot } from "react-dom/client";
import * as UserModule from "./${input.entryFile}";

const Component = UserModule.default || UserModule.App || Object.values(UserModule).find((v) => typeof v === "function");

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return React.createElement(
        "div",
        { style: { padding: "24px", fontFamily: "ui-monospace, monospace", color: "#b91c1c", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px", margin: "16px" } },
        React.createElement("h3", { style: { margin: "0 0 8px 0" } }, "Artifact Runtime Error"),
        React.createElement("pre", { style: { whiteSpace: "pre-wrap", margin: 0, fontSize: "13px" } }, String(this.state.error?.stack || this.state.error))
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById("root");
if (rootEl) {
  const root = createRoot(rootEl);
  if (typeof Component === "function") {
    root.render(React.createElement(ErrorBoundary, null, React.createElement(Component)));
  } else {
    root.render(
      React.createElement(
        "div",
        { style: { padding: "24px", fontFamily: "system-ui, sans-serif", color: "#991b1b" } },
        "No default or App React component export found in ${input.entryFile}."
      )
    );
  }
}
`;

  const virtualPlugin: esbuild.Plugin = {
    name: "oa-sandbox-virtual-fs",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === "__oa_bootstrap__.tsx") {
          return { path: "__oa_bootstrap__.tsx", namespace: "oa-virtual" };
        }
        // Only intercept imports coming from virtual user code (allow resolved allowlisted npm deps to resolve their internal files)
        if (args.namespace === "oa-virtual" || args.importer === "" || args.importer === "__oa_bootstrap__.tsx") {
          if (args.path.startsWith(".") || args.path.startsWith("/")) {
            const resolved = resolveVirtualPath(args.importer || "__oa_bootstrap__.tsx", args.path, input.files);
            if (!resolved) {
              return {
                errors: [{ text: `Unresolved relative import "${args.path}" in artifact bundle` }]
              };
            }
            return { path: resolved, namespace: "oa-virtual" };
          }

          if (args.path.startsWith("node:")) {
            return {
              errors: [{ text: `Disallowed Node.js built-in import "${args.path}" in browser artifact` }]
            };
          }

          const allowed = resolveAllowlisted(args.path);
          if (!allowed) {
            return {
              errors: [
                {
                  text: `Package "${args.path}" is not in the allowlisted browser runtime (${[...ALLOWLISTED_PACKAGES].join(", ")})`
                }
              ]
            };
          }
          return { path: allowed, namespace: "file" };
        }

        // Allow internal sub-imports of already-allowlisted packages inside node_modules
        return undefined;
      });

      build.onLoad({ filter: /.*/, namespace: "oa-virtual" }, (args) => {
        if (args.path === "__oa_bootstrap__.tsx") {
          return { contents: bootstrapSource, loader: "tsx" };
        }
        const contents = input.files[args.path];
        if (contents === undefined) {
          return { errors: [{ text: `Virtual file not found: ${args.path}` }] };
        }
        return { contents, loader: loaderForPath(args.path) };
      });
    }
  };

  try {
    const result = await esbuild.build({
      entryPoints: ["__oa_bootstrap__.tsx"],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: ["es2022"],
      jsx: "automatic",
      minify: false,
      outdir: "out",
      define: {
        "process.env.NODE_ENV": '"production"'
      },
      plugins: [virtualPlugin]
    });

    const jsOut = result.outputFiles.find((f) => f.path.endsWith(".js"));
    const cssOut = result.outputFiles.find((f) => f.path.endsWith(".css"));
    if (!jsOut) {
      parentPort?.postMessage({
        ok: false,
        message: "Compiler produced no JavaScript output",
        diagnostics: []
      });
      return;
    }

    parentPort?.postMessage({
      ok: true,
      js: jsOut.text,
      css: cssOut?.text ?? "",
      warnings: result.warnings.map((w) => w.text)
    });
  } catch (err: unknown) {
    const e = err as { errors?: Array<{ text: string; location?: { file?: string; line?: number } }>; message?: string };
    const diagnostics = (e.errors ?? []).map((d) =>
      d.location?.file ? `${d.location.file}:${d.location.line ?? 0}: ${d.text}` : d.text
    );
    parentPort?.postMessage({
      ok: false,
      message: diagnostics[0] ?? e.message ?? "React artifact compilation failed",
      diagnostics
    });
  }
}

void run();
