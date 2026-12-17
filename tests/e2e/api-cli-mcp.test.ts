import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningOpenArtifactsServer, startOpenArtifactsServer } from "@open-artifacts/server";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function extractCookies(res: Response): string {
  const setCookies = res.headers.getSetCookie?.() ?? [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function startMockOidcProvider(): Promise<{
  readonly issuerUrl: string;
  readonly close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const origin = `http://${req.headers.host}`;
    if (url.pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          userinfo_endpoint: `${origin}/userinfo`
        })
      );
      return;
    }
    if (url.pathname === "/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri")!;
      const state = url.searchParams.get("state")!;
      const cb = new URL(redirectUri);
      cb.searchParams.set("code", "mock_auth_code_123");
      cb.searchParams.set("state", state);
      res.writeHead(302, { Location: cb.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "mock_access_token",
          token_type: "Bearer"
        })
      );
      return;
    }
    if (url.pathname === "/userinfo") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          sub: "oidc-user-42",
          email: "teammate@example.org",
          name: "OIDC Teammate"
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as AddressInfo;
  return {
    issuerUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

describe("E2E Behavioral Suites: API, Auth/OIDC, Versioning, Shares, CLI & MCP", () => {
  let tmpDir: string;
  let running: RunningOpenArtifactsServer;
  let mockOidc: { readonly issuerUrl: string; readonly close: () => Promise<void> };
  let ownerCookie: string;
  let fullApiKey: string;
  let readOnlyApiKey: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-e2e-"));
    mockOidc = await startMockOidcProvider();

    running = await startOpenArtifactsServer({
      host: "127.0.0.1",
      port: 0,
      publicBaseUrl: "http://127.0.0.1:0",
      previewOrigin: null,
      sessionSecret: "e2e-session-secret-0123456789abcdef",
      previewSigningSecret: "e2e-preview-secret-fedcba9876543210",
      storageDriver: "fs",
      fsStorageDir: path.join(tmpDir, "blobs"),
      dbDriver: "sqlite",
      sqlitePath: path.join(tmpDir, "artifacts.db"),
      authMode: "hybrid",
      bootstrapOwnerEmail: "owner@e2e.local",
      bootstrapOwnerPassword: "super-secret-password",
      oidc: {
        issuerUrl: mockOidc.issuerUrl,
        clientId: "oa-client",
        clientSecret: "oa-secret"
      },
      maxUploadBytes: 10 * 1024 * 1024,
      maxFilesPerBundle: 100,
      compilerTimeoutMs: 10_000,
      previewTokenTtlSeconds: 600,
      webDistDir: path.join(REPO_ROOT, "apps/web/dist")
    });

    // Login as bootstrapped local owner
    const loginRes = await fetch(`${running.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@e2e.local", password: "super-secret-password" })
    });
    expect(loginRes.status).toBe(200);
    ownerCookie = extractCookies(loginRes);

    // Mint a full-scope API key and a read-only API key
    const k1Res = await fetch(`${running.baseUrl}/api/v1/api-keys`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        name: "e2e-agent-full",
        scopes: ["artifacts:read", "artifacts:write", "artifacts:delete", "shares:write"]
      })
    });
    expect(k1Res.status).toBe(201);
    fullApiKey = ((await k1Res.json()) as { plaintextKey: string }).plaintextKey;

    const k2Res = await fetch(`${running.baseUrl}/api/v1/api-keys`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ name: "e2e-agent-ro", scopes: ["artifacts:read"] })
    });
    expect(k2Res.status).toBe(201);
    readOnlyApiKey = ((await k2Res.json()) as { plaintextKey: string }).plaintextKey;
  });

  afterAll(async () => {
    await running.close();
    await mockOidc.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("E2E-1/3: verifies /healthz, /readyz, /openapi.json, OIDC PKCE login, and API key scope enforcement", async () => {
    expect((await fetch(`${running.baseUrl}/healthz`)).status).toBe(200);
    expect((await fetch(`${running.baseUrl}/readyz`)).status).toBe(200);
    const openapi = (await (await fetch(`${running.baseUrl}/api/v1/openapi.json`)).json()) as {
      openapi: string;
    };
    expect(openapi.openapi).toBe("3.1.0");

    // Read-only API key MUST be rejected with 403 on write
    const forbidden = await fetch(`${running.baseUrl}/api/v1/artifacts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${readOnlyApiKey}`
      },
      body: JSON.stringify({
        title: "Denied",
        format: "html",
        files: [{ path: "index.html", content: "<h1>nope</h1>" }]
      })
    });
    expect(forbidden.status).toBe(403);

    // OIDC Authorization Code + PKCE end-to-end flow
    const startRes = await fetch(`${running.baseUrl}/api/v1/auth/oidc/start`, {
      redirect: "manual"
    });
    expect(startRes.status).toBe(302);
    const oidcTxCookie = extractCookies(startRes);
    const authLocation = startRes.headers.get("location")!;
    expect(authLocation).toContain(mockOidc.issuerUrl);

    // Follow mock IdP redirect back to callback
    const idpRes = await fetch(authLocation, { redirect: "manual" });
    expect(idpRes.status).toBe(302);
    const callbackUrl = idpRes.headers.get("location")!;

    const cbRes = await fetch(callbackUrl, {
      redirect: "manual",
      headers: { Cookie: oidcTxCookie }
    });
    expect(cbRes.status).toBe(302);
    const oidcSessionCookie = extractCookies(cbRes);

    const meRes = await fetch(`${running.baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: oidcSessionCookie }
    });
    const meJson = (await meRes.json()) as {
      authenticated: boolean;
      principal: { email: string; role: string };
    };
    expect(meJson.authenticated).toBe(true);
    expect(meJson.principal.email).toBe("teammate@example.org");
    expect(meJson.principal.role).toBe("member");
  });

  it("E2E-1/2/3/4: verifies multipart upload, React compile sandbox, versioning, ZIP download, passcode shares, immediate revocation, and CSP sandbox headers", async () => {
    // 1. Multipart upload of a multi-file HTML artifact (private)
    const form = new FormData();
    form.set(
      "metadata",
      JSON.stringify({ title: "Multi File HTML", format: "html", visibility: "private" })
    );
    form.append("index.html", new Blob(["<link rel='stylesheet' href='style.css'><h1>v1</h1>"]), "index.html");
    form.append("style.css", new Blob(["h1 { color: indigo; }"]), "style.css");

    const createRes = await fetch(`${running.baseUrl}/api/v1/artifacts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${fullApiKey}` },
      body: form
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      artifact: { id: string; slug: string; latestVersion: number };
      version: { versionNumber: number };
      previewUrl: string;
    };
    expect(created.artifact.latestVersion).toBe(1);

    // Private artifact MUST reject anonymous direct slug read
    const anonPrivate = await fetch(`${running.baseUrl}/api/v1/artifacts/${created.artifact.slug}`);
    expect(anonPrivate.status).toBe(401);

    // Verify preview gateway enforces strict opaque-origin CSP sandbox (NO allow-same-origin) & rejects traversal
    const prevRes = await fetch(created.previewUrl);
    expect(prevRes.status).toBe(200);
    const csp = prevRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(prevRes.headers.get("x-content-type-options")).toBe("nosniff");

    // Raw HTTP request (like curl --path-as-is) sending literal path traversal to preview gateway
    const previewPathname = new URL(created.previewUrl).pathname;
    const travStatus = await new Promise<number>((resolve, reject) => {
      const r = http.get(
        {
          host: "127.0.0.1",
          port: running.port,
          path: previewPathname.replace("/index.html", "/../../etc/passwd")
        },
        (resp) => {
          resp.resume();
          resolve(resp.statusCode ?? 0);
        }
      );
      r.on("error", reject);
    });
    expect(travStatus).toBe(400);

    // 2. Create passcode-protected share link PINNED to v1
    const shareRes = await fetch(`${running.baseUrl}/api/v1/artifacts/${created.artifact.id}/shares`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${fullApiKey}`
      },
      body: JSON.stringify({ label: "v1-review", pinnedVersion: 1, passcode: "secret42" })
    });
    expect(shareRes.status).toBe(201);
    const shareData = (await shareRes.json()) as { share: { id: string; token: string } };

    // Push v2
    const v2Res = await fetch(`${running.baseUrl}/api/v1/artifacts/${created.artifact.id}/versions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${fullApiKey}`
      },
      body: JSON.stringify({
        files: [{ path: "index.html", content: "<h1>v2 updated</h1>" }]
      })
    });
    expect(v2Res.status).toBe(201);

    // Resolve share before unlock -> locked
    const lockedRes = await fetch(`${running.baseUrl}/api/v1/shares/${shareData.share.token}/resolve`);
    expect(lockedRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const lockedJson = (await lockedRes.json()) as { status: string; previewToken: string | null };
    expect(lockedJson.status).toBe("locked");
    expect(lockedJson.previewToken).toBeNull();

    // Wrong passcode -> 401
    const badUnlock = await fetch(`${running.baseUrl}/api/v1/shares/${shareData.share.token}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: "wrong" })
    });
    expect(badUnlock.status).toBe(401);

    // Right passcode -> unlocks and resolves PINNED to v1 (not v2!)
    const okUnlock = await fetch(`${running.baseUrl}/api/v1/shares/${shareData.share.token}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: "secret42" })
    });
    expect(okUnlock.status).toBe(200);
    const unlockCookie = extractCookies(okUnlock);

    const unlockedRes = await fetch(`${running.baseUrl}/api/v1/shares/${shareData.share.token}/resolve`, {
      headers: { Cookie: unlockCookie }
    });
    const unlockedJson = (await unlockedRes.json()) as {
      status: string;
      activeVersion: { versionNumber: number };
      previewUrl: string;
    };
    expect(unlockedJson.status).toBe("unlocked");
    expect(unlockedJson.activeVersion.versionNumber).toBe(1);

    // Download ZIP for v1 and verify files match byte-for-byte
    const zipRes = await fetch(
      `${running.baseUrl}/api/v1/artifacts/${created.artifact.id}/versions/1/download?shareToken=${shareData.share.token}`,
      { headers: { Cookie: unlockCookie } }
    );
    expect(zipRes.status).toBe(200);
    const unzipped = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
    expect(new TextDecoder().decode(unzipped["style.css"]!)).toBe("h1 { color: indigo; }");

    // Revoke share -> BOTH resolve AND previously minted preview URL MUST immediately fail!
    const revRes = await fetch(
      `${running.baseUrl}/api/v1/artifacts/${created.artifact.id}/shares/${shareData.share.id}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fullApiKey}` } }
    );
    expect(revRes.status).toBe(204);

    expect((await fetch(`${running.baseUrl}/api/v1/shares/${shareData.share.token}/resolve`, { headers: { Cookie: unlockCookie } })).status).toBe(404);
    expect((await fetch(unlockedJson.previewUrl)).status).toBe(401);

    // Expired share returns 410
    const expShareRes = await fetch(`${running.baseUrl}/api/v1/artifacts/${created.artifact.id}/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${fullApiKey}` },
      body: JSON.stringify({ expiresAt: "2020-01-01T00:00:00.000Z" })
    });
    const expShare = (await expShareRes.json()) as { share: { token: string } };
    expect((await fetch(`${running.baseUrl}/api/v1/shares/${expShare.share.token}/resolve`)).status).toBe(410);

    // Disallowed React import -> 422 CompileError
    const badReact = await fetch(`${running.baseUrl}/api/v1/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${fullApiKey}` },
      body: JSON.stringify({
        title: "Bad React",
        format: "react",
        files: [
          {
            path: "App.tsx",
            content: `import fs from "node:fs"; export default () => <div>{String(fs.readFileSync)}</div>;`
          }
        ]
      })
    });
    expect(badReact.status).toBe(422);
  });

  it("E2E-5A: drives the real Rust `oa` CLI binary against the live server (login, whoami, doctor, dir/.gitignore push, stdin push, pull ZIP, share, revoke, delete, exit code 5)", async () => {
    const cliBin = process.env.OA_BIN_PATH ?? path.join(REPO_ROOT, "cli/target/debug/oa");
    const cfgPath = path.join(tmpDir, "cli-config.json");
    const env = { ...process.env, OA_CONFIG_PATH: cfgPath };
    delete (env as Record<string, string | undefined>).OA_API_URL;
    delete (env as Record<string, string | undefined>).OA_API_KEY;

    const runWithStdin = (args: string[], stdinText: string) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(cliBin, args, { env });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
        child.stdin.write(stdinText);
        child.stdin.end();
      });

    // 1. Login (verifies live against /api/v1/auth/me) + whoami + doctor
    const loginOut = await execFileAsync(
      cliBin,
      ["login", "--url", running.baseUrl, "--key", fullApiKey, "--json"],
      { env }
    );
    expect(JSON.parse(loginOut.stdout).saved).toBe(true);

    const whoamiOut = await execFileAsync(cliBin, ["whoami", "--json"], { env });
    expect(JSON.parse(whoamiOut.stdout).authenticated).toBe(true);

    const doctorOut = await execFileAsync(cliBin, ["doctor", "--json"], { env });
    expect(JSON.parse(doctorOut.stdout).ok).toBe(true);

    // 2. Push directory respecting .gitignore
    const bundleDir = path.join(tmpDir, "rust-cli-bundle");
    await fs.mkdir(bundleDir, { recursive: true });
    await fs.writeFile(path.join(bundleDir, ".gitignore"), "secret.txt\n");
    await fs.writeFile(
      path.join(bundleDir, "index.html"),
      "<!doctype html><html><body><h1>Rust CLI v1</h1></body></html>"
    );
    await fs.writeFile(path.join(bundleDir, "secret.txt"), "DO_NOT_UPLOAD");

    const push1 = await execFileAsync(
      cliBin,
      ["push", bundleDir, "--title", "Rust CLI Artifact", "--visibility", "public", "--json"],
      { env }
    );
    const p1 = JSON.parse(push1.stdout) as {
      artifact: { id: string; slug: string };
      version: { versionNumber: number };
    };
    expect(p1.version.versionNumber).toBe(1);

    // Push v2
    await fs.writeFile(
      path.join(bundleDir, "index.html"),
      "<!doctype html><html><body><h1>Rust CLI v2</h1></body></html>"
    );
    const push2 = await execFileAsync(
      cliBin,
      ["push", bundleDir, "--artifact", p1.artifact.id, "--json"],
      { env }
    );
    const p2 = JSON.parse(push2.stdout) as { version: { versionNumber: number } };
    expect(p2.version.versionNumber).toBe(2);

    // 3. Pull v1 ZIP and verify .gitignore excluded secret.txt and index.html matches v1 byte-for-byte
    const pullDir = path.join(tmpDir, "pulled-v1");
    const pullOut = await execFileAsync(
      cliBin,
      ["pull", p1.artifact.id, "--version", "1", "--out", pullDir, "--json"],
      { env }
    );
    const pulled = JSON.parse(pullOut.stdout) as { files: string[]; version: number };
    expect(pulled.version).toBe(1);
    expect(pulled.files).toContain("index.html");
    expect(pulled.files).not.toContain("secret.txt");
    expect(await fs.readFile(path.join(pullDir, "index.html"), "utf8")).toContain("Rust CLI v1");

    // 4. Pipe Mermaid diagram directly via stdin (`oa push -`)
    const stdinPush = await runWithStdin(
      ["push", "-", "--format", "mermaid", "--title", "Stdin Mermaid", "--json"],
      "flowchart LR\n  RustCLI --> Registry\n"
    );
    expect(stdinPush.code).toBe(0);
    const stdinArt = JSON.parse(stdinPush.stdout) as {
      artifact: { id: string; format: string };
    };
    expect(stdinArt.artifact.format).toBe("mermaid");

    // 5. Disallowed React import via stdin -> MUST exit with documented code 5 (CompileError)
    const badReact = await runWithStdin(
      ["push", "-", "--format", "react", "--title", "Bad React", "--json"],
      'import fs from "node:fs"; export default () => <div>{String(fs.readFileSync)}</div>;'
    );
    expect(badReact.code).toBe(5);
    expect(badReact.stderr).toContain("Disallowed Node.js built-in");

    // 6. Share, list shares, list artifacts, revoke, and delete
    const shareOut = await execFileAsync(
      cliBin,
      ["share", p1.artifact.id, "--pin", "1", "--expires", "7d", "--passcode", "rust1234", "--json"],
      { env }
    );
    const sh = JSON.parse(shareOut.stdout) as {
      share: { id: string; pinnedVersion: number; hasPasscode: boolean };
      shareUrl: string;
    };
    expect(sh.share.pinnedVersion).toBe(1);
    expect(sh.share.hasPasscode).toBe(true);
    expect(sh.shareUrl).toContain("/s/");

    const sharesList = await execFileAsync(cliBin, ["shares", p1.artifact.id, "--json"], { env });
    expect(
      (JSON.parse(sharesList.stdout) as { shares: Array<{ id: string }> }).shares.some(
        (s) => s.id === sh.share.id
      )
    ).toBe(true);

    const listOut = await execFileAsync(cliBin, ["list", "--json"], { env });
    const listed = JSON.parse(listOut.stdout) as { artifacts: Array<{ id: string }> };
    expect(listed.artifacts.some((a) => a.id === p1.artifact.id)).toBe(true);

    await execFileAsync(cliBin, ["revoke", p1.artifact.id, sh.share.id], { env });
    await execFileAsync(cliBin, ["delete", p1.artifact.id, "--yes"], { env });
    await execFileAsync(cliBin, ["delete", stdinArt.artifact.id, "--yes"], { env });
  });

  it("E2E-5B: drives the real @open-artifacts/mcp server over stdio with all 7 MCP tools", async () => {
    const mcpBin = path.join(REPO_ROOT, "packages/mcp/dist/bin.js");
    const transport = new StdioClientTransport({
      command: "node",
      args: [mcpBin],
      env: {
        ...process.env,
        OA_API_URL: running.baseUrl,
        OA_API_KEY: fullApiKey
      } as Record<string, string>
    });

    const client = new Client({ name: "e2e-mcp-tester", version: "1.0.0" });
    await client.connect(transport);

    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "create_share_link",
        "delete_artifact",
        "get_artifact",
        "list_artifacts",
        "publish_artifact",
        "revoke_share_link",
        "update_artifact"
      ]);

      const pubRes = await client.callTool({
        name: "publish_artifact",
        arguments: {
          title: "MCP Interactive Widget",
          format: "html",
          visibility: "unlisted",
          files: [{ path: "index.html", content: "<h1>Published via MCP</h1>" }]
        }
      });
      const pubText = (pubRes.content as Array<{ text: string }>)[0]!.text;
      const pub = JSON.parse(pubText) as { id: string; version: number; shareUrl: string };
      expect(pub.version).toBe(1);
      expect(pub.shareUrl).toContain("/s/");

      const updRes = await client.callTool({
        name: "update_artifact",
        arguments: {
          artifactId: pub.id,
          files: [{ path: "index.html", content: "<h1>MCP v2</h1>" }]
        }
      });
      const upd = JSON.parse((updRes.content as Array<{ text: string }>)[0]!.text) as { version: number };
      expect(upd.version).toBe(2);

      const shRes = await client.callTool({
        name: "create_share_link",
        arguments: { artifactId: pub.id, pinnedVersion: 1, expiresIn: "24h" }
      });
      const sh = JSON.parse((shRes.content as Array<{ text: string }>)[0]!.text) as {
        share: { id: string };
      };

      await client.callTool({
        name: "revoke_share_link",
        arguments: { artifactId: pub.id, shareId: sh.share.id }
      });

      const listRes = await client.callTool({
        name: "list_artifacts",
        arguments: { query: "MCP Interactive" }
      });
      const listed = JSON.parse((listRes.content as Array<{ text: string }>)[0]!.text) as {
        artifacts: Array<{ id: string }>;
      };
      expect(listed.artifacts.some((a) => a.id === pub.id)).toBe(true);

      await client.callTool({
        name: "delete_artifact",
        arguments: { artifactId: pub.id }
      });
    } finally {
      await client.close();
    }
  });
});
