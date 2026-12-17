import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { makeArtifactCompiler } from "./index.js";

describe("Esbuild ArtifactCompiler", () => {
  it("compiles a React TSX artifact using allowlisted react + lucide-react in an isolated worker", async () => {
    const compiler = makeArtifactCompiler();
    const bundle = await Effect.runPromise(
      compiler.compile({
        format: "react",
        title: "Counter App",
        files: [
          {
            path: "App.tsx",
            content: `
              import { useState } from "react";
              import { Sparkles } from "lucide-react";
              export default function App() {
                const [n, setN] = useState(0);
                return (
                  <button onClick={() => setN((v) => v + 1)}>
                    <Sparkles size={16} /> Count: {n}
                  </button>
                );
              }
            `
          }
        ]
      })
    );

    expect(bundle.entryFile).toBe("index.html");
    expect(bundle.distManifest.map((m) => m.path)).toContain("index.html");
    expect(bundle.distManifest.map((m) => m.path)).toContain("app.js");
    const appJs = bundle.distFiles.find((f) => f.path === "app.js");
    expect(appJs).toBeDefined();
    expect(new TextDecoder().decode(appJs!.data)).toContain("Count:");
  });

  it("blocks Node built-ins (node:fs) and non-allowlisted imports", async () => {
    const compiler = makeArtifactCompiler();
    const res = await Effect.runPromise(
      Effect.either(
        compiler.compile({
          format: "react",
          files: [
            {
              path: "App.tsx",
              content: `import fs from "node:fs"; export default function App() { return <div>{String(fs)}</div>; }`
            }
          ]
        })
      )
    );

    expect(res._tag).toBe("Left");
    if (res._tag === "Left") {
      expect(res.left._tag).toBe("CompileError");
      expect(res.left.message).toContain("Disallowed Node.js built-in");
    }
  });

  it("rejects path traversal and oversized bundles", async () => {
    const compiler = makeArtifactCompiler({ maxUploadBytes: 32 });
    const traversal = await Effect.runPromise(
      Effect.either(
        compiler.compile({
          format: "html",
          files: [{ path: "../escape.html", content: "<h1>bad</h1>" }]
        })
      )
    );
    expect(traversal._tag).toBe("Left");
    if (traversal._tag === "Left") {
      expect(traversal.left._tag).toBe("ValidationError");
    }

    const tooBig = await Effect.runPromise(
      Effect.either(
        compiler.compile({
          format: "html",
          files: [{ path: "index.html", content: "x".repeat(64) }]
        })
      )
    );
    expect(tooBig._tag).toBe("Left");
    if (tooBig._tag === "Left") {
      expect(tooBig.left._tag).toBe("PayloadTooLargeError");
    }
  });
});
