import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { type RunningOpenArtifactsServer, startOpenArtifactsServer } from "../../apps/server/dist/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

let tmpDir: string;
let running: RunningOpenArtifactsServer;
let apiKey: string;

test.beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-pw-"));
  running = await startOpenArtifactsServer({
    host: "127.0.0.1",
    port: 0,
    publicBaseUrl: "http://127.0.0.1:0",
    previewOrigin: null,
    sessionSecret: "pw-session-secret-0123456789abcdef",
    previewSigningSecret: "pw-preview-secret-fedcba9876543210",
    storageDriver: "fs",
    fsStorageDir: path.join(tmpDir, "blobs"),
    dbDriver: "sqlite",
    sqlitePath: path.join(tmpDir, "artifacts.db"),
    authMode: "local",
    bootstrapOwnerEmail: "owner@pw.local",
    bootstrapOwnerPassword: "pw-password-123",
    oidc: null,
    maxUploadBytes: 10 * 1024 * 1024,
    maxFilesPerBundle: 100,
    compilerTimeoutMs: 10_000,
    previewTokenTtlSeconds: 600,
    webDistDir: path.join(REPO_ROOT, "apps/web/dist")
  });

  const loginRes = await fetch(`${running.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "owner@pw.local", password: "pw-password-123" })
  });
  const cookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");

  const keyRes = await fetch(`${running.baseUrl}/api/v1/api-keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      name: "pw-e2e-key",
      scopes: ["artifacts:read", "artifacts:write", "artifacts:delete", "shares:write"]
    })
  });
  apiKey = ((await keyRes.json()) as { plaintextKey: string }).plaintextKey;
});

test.afterAll(async () => {
  await running.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function publish(body: Record<string, unknown>) {
  const res = await fetch(`${running.baseUrl}/api/v1/artifacts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body)
  });
  expect(res.status).toBe(201);
  return (await res.json()) as {
    artifact: { id: string; slug: string };
    shareLink: { token: string } | null;
    viewUrl: string;
    shareUrl: string | null;
  };
}

test("E2E-1/2: renders all 5 artifact formats interactively, toggles source drawer, and switches versions", async ({ page }) => {
  // 1. Interactive React TSX artifact (compiled at publish time!)
  const reactArt = await publish({
    title: "Interactive React Counter",
    format: "react",
    visibility: "public",
    files: [
      {
        path: "App.tsx",
        content: `
          import { useState } from "react";
          import { Sparkles } from "lucide-react";
          export default function App() {
            const [count, setCount] = useState(0);
            return (
              <main style={{ padding: 20 }}>
                <h1>React Counter v1</h1>
                <button id="inc-btn" onClick={() => setCount(c => c + 1)}>
                  <Sparkles size={14} /> Clicks: {count}
                </button>
              </main>
            );
          }
        `
      }
    ]
  });

  // Push v2 so we can test version switching in the UI
  const v2Res = await fetch(`${running.baseUrl}/api/v1/artifacts/${reactArt.artifact.id}/versions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      files: [
        {
          path: "App.tsx",
          content: `
            import { useState } from "react";
            export default function App() {
              const [count, setCount] = useState(10);
              return <main><h1>React Counter v2</h1><button id="inc-btn" onClick={() => setCount(c => c + 1)}>Clicks: {count}</button></main>;
            }
          `
        }
      ]
    })
  });
  expect(v2Res.status).toBe(201);

  await page.goto(reactArt.viewUrl);
  await expect(page.getByTestId("artifact-title")).toHaveText("Interactive React Counter");

  const frame = page.frameLocator('[data-testid="artifact-iframe"]');
  await expect(frame.locator("h1")).toHaveText("React Counter v2");
  await frame.locator("#inc-btn").click();
  await expect(frame.locator("#inc-btn")).toContainText("Clicks: 11");

  // Switch back to v1 via version dropdown
  await page.getByTestId("version-selector").selectOption("1");
  await expect(frame.locator("h1")).toHaveText("React Counter v1");

  // Open source drawer and inspect App.tsx
  await page.getByTestId("toggle-source").click();
  await expect(page.getByTestId("source-drawer")).toContainText("React Counter v1");

  // 2. Markdown with GFM + KaTeX + embedded Mermaid
  const mdArt = await publish({
    title: "Spec Report",
    format: "markdown",
    visibility: "public",
    files: [
      {
        path: "README.md",
        content: "# Architecture Report\n\nFormula: $a^2 + b^2 = c^2$\n\n```mermaid\nflowchart LR\n  A[Agent] --> B[Registry]\n```\n"
      }
    ]
  });
  await page.goto(mdArt.viewUrl);
  await expect(page.getByTestId("markdown-viewer")).toContainText("Architecture Report");
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.locator(".oa-mermaid-block svg").first()).toBeVisible();

  // 3. SVG artifact
  const svgArt = await publish({
    title: "Vector Logo",
    format: "svg",
    visibility: "public",
    files: [
      {
        path: "logo.svg",
        content: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#4f46e5"/><text x="10" y="35" fill="#fff">OA-SVG</text></svg>`
      }
    ]
  });
  await page.goto(svgArt.viewUrl);
  await expect(page.getByTestId("svg-viewer")).toContainText("OA-SVG");

  // 4. Mermaid artifact
  const mmdArt = await publish({
    title: "Flow Diagram",
    format: "mermaid",
    visibility: "public",
    files: [{ path: "flow.mmd", content: "flowchart TD\n  Start --> Done" }]
  });
  await page.goto(mmdArt.viewUrl);
  await expect(page.locator('[data-testid="mermaid-viewer"] svg').first()).toBeVisible();
});

test("E2E-3: passcode-protected share link unlocks only with correct passcode in browser", async ({ browser }) => {
  const art = await publish({
    title: "Private Secret Brief",
    format: "html",
    visibility: "private",
    files: [{ path: "index.html", content: "<h1>Top Secret Brief</h1>" }],
    share: { label: "Locked Share", passcode: "open-sesame" }
  });

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(art.shareUrl!);

  await expect(page.getByTestId("passcode-form")).toBeVisible();
  await page.getByTestId("passcode-input").fill("wrong-pass");
  await page.getByTestId("passcode-submit").click();
  await expect(page.getByTestId("passcode-error")).toBeVisible();

  await page.getByTestId("passcode-input").fill("open-sesame");
  await page.getByTestId("passcode-submit").click();

  const frame = page.frameLocator('[data-testid="artifact-iframe"]');
  await expect(frame.locator("h1")).toHaveText("Top Secret Brief");
  await ctx.close();
});

test("E2E-4: hostile HTML artifact is strictly isolated from owner session cookies, parent DOM, localStorage, and authenticated API", async ({ page }) => {
  // 1. Login as owner in browser so real HttpOnly session cookie & localStorage sentinel exist
  await page.goto(running.baseUrl);
  await page.getByTestId("login-email").fill("owner@pw.local");
  await page.getByTestId("login-password").fill("pw-password-123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("new-artifact-btn")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("oa_secret_sentinel", "DO_NOT_LEAK"));

  // 2. Publish a hostile HTML artifact attempting XSS exfiltration
  const hostile = await publish({
    title: "Hostile XSS Probe",
    format: "html",
    visibility: "public",
    files: [
      {
        path: "index.html",
        content: `<!doctype html><html><body>
          <pre id="report">running</pre>
          <script>
            (async () => {
              const out = {
                origin: window.origin,
                cookieBlocked: false,
                parentBlocked: false,
                storageBlocked: false,
                apiBlocked: false
              };
              try {
                out.cookieBlocked = (document.cookie === "");
              } catch (e) {
                out.cookieBlocked = true;
              }
              try {
                void window.parent.document.title;
                out.parentBlocked = false;
              } catch (e) {
                out.parentBlocked = true;
              }
              try {
                const v = window.localStorage.getItem("oa_secret_sentinel");
                out.storageBlocked = (v === null);
              } catch (e) {
                out.storageBlocked = true;
              }
              try {
                const res = await fetch(${JSON.stringify(running.baseUrl + "/api/v1/api-keys")}, { credentials: "include" });
                out.apiBlocked = (res.status === 401 || res.status === 403);
              } catch (e) {
                out.apiBlocked = true;
              }
              document.getElementById("report").textContent = JSON.stringify(out);
            })();
          </script>
        </body></html>`
      }
    ]
  });

  await page.goto(hostile.viewUrl);
  const frame = page.frameLocator('[data-testid="artifact-iframe"]');
  await expect(frame.locator("#report")).not.toHaveText("running");

  const reportText = await frame.locator("#report").innerText();
  const report = JSON.parse(reportText) as {
    origin: string;
    cookieBlocked: boolean;
    parentBlocked: boolean;
    storageBlocked: boolean;
    apiBlocked: boolean;
  };

  expect(report.origin).toBe("null"); // Opaque sandbox origin!
  expect(report.cookieBlocked).toBe(true);
  expect(report.parentBlocked).toBe(true);
  expect(report.storageBlocked).toBe(true);
  expect(report.apiBlocked).toBe(true);
});

test("E2E-5: hostile SVG and Markdown artifacts are sanitized and cannot execute scripts in control-plane origin", async ({ page }) => {
  // Login as owner so a real session cookie & localStorage sentinel are present
  await page.goto(running.baseUrl);
  await page.getByTestId("login-email").fill("owner@pw.local");
  await page.getByTestId("login-password").fill("pw-password-123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("new-artifact-btn")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("oa_secret_sentinel", "DO_NOT_LEAK"));

  // 1. Hostile SVG artifact
  const hostileSvg = await publish({
    title: "Hostile SVG Probe",
    format: "svg",
    visibility: "public",
    files: [
      {
        path: "evil.svg",
        content: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" onload="window.__svgXss=1">
          <script>window.__svgXss=2;</script>
          <rect width="120" height="60" fill="#4f46e5"/>
          <image href="x" onerror="window.__svgXss=3"/>
          <foreignObject width="100" height="50"><img src="x" onerror="window.__svgXss=4" /></foreignObject>
          <text x="10" y="35" fill="#fff">SAFE-SVG</text>
        </svg>`
      }
    ]
  });

  await page.goto(hostileSvg.viewUrl);
  await expect(page.getByTestId("svg-viewer")).toContainText("SAFE-SVG");
  await page.waitForTimeout(200);
  const svgXss = await page.evaluate(() => (window as unknown as { __svgXss?: number }).__svgXss ?? null);
  expect(svgXss).toBeNull();
  expect(await page.locator('[data-testid="svg-viewer"] script, [data-testid="svg-viewer"] foreignObject').count()).toBe(0);

  // 2. Hostile Markdown artifact
  const hostileMd = await publish({
    title: "Hostile Markdown Probe",
    format: "markdown",
    visibility: "public",
    files: [
      {
        path: "README.md",
        content: `# Safe Heading

<script>window.__mdXss = 1;</script>
<img src="x" onerror="window.__mdXss = 2" />
<iframe srcdoc="<script>parent.__mdXss = 3</script>"></iframe>

[evil](javascript:window.__mdXss=4)
`
      }
    ]
  });

  await page.goto(hostileMd.viewUrl);
  await expect(page.getByTestId("markdown-viewer")).toContainText("Safe Heading");
  await page.waitForTimeout(200);
  const mdXss = await page.evaluate(() => (window as unknown as { __mdXss?: number }).__mdXss ?? null);
  expect(mdXss).toBeNull();
  expect(await page.locator('[data-testid="markdown-viewer"] script, [data-testid="markdown-viewer"] iframe').count()).toBe(0);
  const links = page.locator('[data-testid="markdown-viewer"] a');
  const linkCount = await links.count();
  for (let i = 0; i < linkCount; i++) {
    const href = await links.nth(i).getAttribute("href");
    expect(href ?? "").not.toMatch(/^\s*javascript:/i);
  }
});
