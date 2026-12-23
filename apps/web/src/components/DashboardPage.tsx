import {
  Box,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  LogOut,
  Plus,
  Search,
  Share2,
  Trash2
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  ApiError,
  type ApiKeyItem,
  type Artifact,
  type ArtifactFormat,
  type ArtifactVisibility,
  type AuthMe,
  type PublicConfig,
  type ShareLink,
  api
} from "../api";

interface DashboardPageProps {
  config: PublicConfig;
  me: AuthMe;
  onAuthChanged: () => void;
  onOpenArtifact: (slug: string) => void;
}

const STARTER_CONTENT: Record<ArtifactFormat, { file: string; content: string }> = {
  html: {
    file: "index.html",
    content: `<!doctype html>\n<html><body style="font-family:system-ui;padding:2rem;">\n  <h1>Hello from Open Artifacts</h1>\n  <button onclick="this.textContent='Clicked!'">Click me</button>\n</body></html>`
  },
  react: {
    file: "App.tsx",
    content: `import { useState } from "react";\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return <div style={{padding:24}}><h1>Interactive React Artifact</h1><button onClick={() => setCount(c => c + 1)}>Count: {count}</button></div>;\n}`
  },
  markdown: {
    file: "README.md",
    content: `# Technical Report\n\nSupports GFM tables, math ($E = mc^2$), and Mermaid.\n`
  },
  svg: {
    file: "diagram.svg",
    content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120" width="240" height="120"><rect width="240" height="120" rx="16" fill="#4f46e5"/><text x="120" y="68" text-anchor="middle" fill="#fff" font-size="20" font-family="system-ui">Open Artifacts</text></svg>`
  },
  mermaid: {
    file: "diagram.mmd",
    content: `flowchart LR\n  Agent["Coding Agent (pi)"] --> Registry["Open Artifacts"]\n  Registry --> S3["S3 / Spaces"]`
  }
};

export function DashboardPage({ config, me, onAuthChanged, onOpenArtifact }: DashboardPageProps) {
  const [tab, setTab] = useState<"artifacts" | "keys">("artifacts");
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [query, setQuery] = useState("");
  const [formatFilter, setFormatFilter] = useState("");

  // Login form
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);

  // Create modal
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newFormat, setNewFormat] = useState<ArtifactFormat>("html");
  const [newVis, setNewVis] = useState<ArtifactVisibility>("unlisted");
  const [newFilePath, setNewFilePath] = useState(STARTER_CONTENT.html.file);
  const [newContent, setNewContent] = useState(STARTER_CONTENT.html.content);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Share modal
  const [shareTarget, setShareTarget] = useState<Artifact | null>(null);
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [shareLabel, setShareLabel] = useState("");
  const [sharePasscode, setSharePasscode] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // API keys
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [keyName, setKeyName] = useState("pi-coding-agent");
  const [mintedKey, setMintedKey] = useState<string | null>(null);

  const loadArtifacts = async () => {
    const res = await api.listArtifacts({
      q: query || undefined,
      format: formatFilter || undefined
    });
    setArtifacts(res.artifacts);
  };

  const loadKeys = async () => {
    if (!me.authenticated) return;
    const res = await api.listApiKeys();
    setKeys(res.apiKeys);
  };

  useEffect(() => {
    void loadArtifacts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, formatFilter, me.authenticated]);

  useEffect(() => {
    if (tab === "keys" && me.authenticated) {
      void loadKeys();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, me.authenticated]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try {
      await api.login(email, password);
      setPassword("");
      onAuthChanged();
    } catch (err) {
      setLoginError(err instanceof ApiError ? err.message : "Login failed");
    }
  };

  const handleLogout = async () => {
    await api.logout();
    onAuthChanged();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    try {
      const res = await api.createArtifact({
        title: newTitle || "Untitled Artifact",
        format: newFormat,
        visibility: newVis,
        files: [{ path: newFilePath, content: newContent }]
      });
      setShowCreate(false);
      setNewTitle("");
      await loadArtifacts();
      onOpenArtifact(res.artifact.slug);
    } catch (err) {
      setCreateErr(err instanceof ApiError ? err.message : "Publish failed");
    }
  };

  const openShareModal = async (art: Artifact) => {
    setShareTarget(art);
    const res = await api.listShares(art.id);
    setShares(res.shares);
  };

  const handleCreateShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareTarget) return;
    await api.createShare(shareTarget.id, {
      label: shareLabel || "Share link",
      passcode: sharePasscode || undefined
    });
    setShareLabel("");
    setSharePasscode("");
    const res = await api.listShares(shareTarget.id);
    setShares(res.shares);
  };

  const handleRevokeShare = async (shareId: string) => {
    if (!shareTarget) return;
    await api.revokeShare(shareTarget.id, shareId);
    const res = await api.listShares(shareTarget.id);
    setShares(res.shares);
  };

  const handleMintKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.mintApiKey(keyName || "agent-key", [
      "artifacts:read",
      "artifacts:write",
      "artifacts:delete",
      "shares:write"
    ]);
    setMintedKey(res.plaintextKey);
    await loadKeys();
  };

  const agentKickstartPrompt = `Install and set up Open Artifacts for me by following https://raw.githubusercontent.com/scriptonist/open-artifacts/main/skills/open-artifacts/references/setup.md and connect it to ${config.publicBaseUrl}`;
  const skillInstallCmd = "npx skills add scriptonist/open-artifacts";

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Box className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight">Open Artifacts</h1>
              <p className="text-xs text-zinc-400">Self-hosted artifact registry for coding agents</p>
            </div>
          </div>

          {me.authenticated && me.principal && (
            <div className="flex items-center gap-3">
              <nav className="flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
                <button
                  onClick={() => setTab("artifacts")}
                  className={`rounded-md px-3 py-1.5 ${tab === "artifacts" ? "bg-zinc-800 text-white" : "text-zinc-400"}`}
                >
                  Artifacts
                </button>
                <button
                  data-testid="tab-api-keys"
                  onClick={() => setTab("keys")}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 ${tab === "keys" ? "bg-zinc-800 text-white" : "text-zinc-400"}`}
                >
                  <KeyRound className="h-3.5 w-3.5" /> API Keys & Agents
                </button>
              </nav>
              <span className="hidden text-xs text-zinc-400 sm:inline">{me.principal.email}</span>
              <button
                onClick={() => void handleLogout()}
                className="rounded-lg border border-zinc-800 p-2 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        {!me.authenticated ? (
          <div className="mx-auto max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 shadow-xl">
            <h2 className="mb-1 text-lg font-semibold">Sign in to your registry</h2>
            <p className="mb-5 text-sm text-zinc-400">
              Manage published artifacts, share links, and scoped API keys for your coding agents.
            </p>
            {(config.authMode === "local" || config.authMode === "hybrid") && (
              <form onSubmit={handleLogin} data-testid="login-form" className="space-y-3">
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Owner email"
                  data-testid="login-email"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                  required
                />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  data-testid="login-password"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                  required
                />
                {loginError && <p className="text-xs text-red-400">{loginError}</p>}
                <button
                  type="submit"
                  data-testid="login-submit"
                  className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
                >
                  Sign In
                </button>
              </form>
            )}
            {config.oidcEnabled && (
              <a
                href="/api/v1/auth/oidc/start"
                data-testid="oidc-login-btn"
                className="mt-3 block w-full rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-2 text-center text-sm font-medium text-zinc-200 hover:bg-zinc-800"
              >
                Continue with OIDC
              </a>
            )}
          </div>
        ) : tab === "artifacts" ? (
          <div>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-1 items-center gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search artifacts..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <select
                  value={formatFilter}
                  onChange={(e) => setFormatFilter(e.target.value)}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200"
                >
                  <option value="">All formats</option>
                  <option value="html">HTML</option>
                  <option value="react">React</option>
                  <option value="markdown">Markdown</option>
                  <option value="svg">SVG</option>
                  <option value="mermaid">Mermaid</option>
                </select>
              </div>
              <button
                data-testid="new-artifact-btn"
                onClick={() => setShowCreate(true)}
                className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
              >
                <Plus className="h-4 w-4" /> New Artifact
              </button>
            </div>

            {artifacts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 p-12 text-center text-zinc-400">
                No artifacts yet. Click <strong>New Artifact</strong> or push from your coding agent via{" "}
                <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-indigo-300">oa push</code>.
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {artifacts.map((art) => (
                  <div
                    key={art.id}
                    className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 transition hover:border-zinc-700"
                  >
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] uppercase text-indigo-300">
                          {art.format}
                        </span>
                        <span className="font-mono text-xs text-zinc-400">
                          v{art.latestVersion} · {art.visibility}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-zinc-100">{art.title}</h3>
                      <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                        {art.description || art.slug}
                      </p>
                    </div>
                    <div className="mt-4 flex items-center justify-between border-t border-zinc-800 pt-3">
                      <button
                        onClick={() => onOpenArtifact(art.slug)}
                        className="flex items-center gap-1 text-xs font-medium text-indigo-400 hover:text-indigo-300"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Open
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => void openShareModal(art)}
                          className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          title="Manage shares"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            await api.deleteArtifact(art.id);
                            await loadArtifacts();
                          }}
                          className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-red-400"
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h2 className="mb-3 text-base font-semibold">Mint Scoped Agent API Key</h2>
              <form onSubmit={handleMintKey} className="flex flex-wrap gap-3">
                <input
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="Key label (e.g. pi-agent, claude-code)"
                  className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                  required
                />
                <button
                  type="submit"
                  data-testid="mint-key-btn"
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
                >
                  Create Key
                </button>
              </form>
              {mintedKey && (
                <div className="mt-4 rounded-lg border border-emerald-700 bg-emerald-950/50 p-3 text-xs">
                  <p className="mb-1 font-semibold text-emerald-300">
                    Copy this API key now — it will not be shown again:
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <code data-testid="minted-key-value" className="break-all font-mono text-emerald-100">
                      {mintedKey}
                    </code>
                    <button
                      onClick={() => copyText("minted", mintedKey)}
                      className="rounded bg-emerald-700 px-2 py-1 text-white"
                    >
                      {copiedId === "minted" ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h2 className="mb-3 text-base font-semibold">Active & Revoked Keys</h2>
              <div className="space-y-2">
                {keys.map((k) => (
                  <div
                    key={k.id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2.5 text-sm"
                  >
                    <div>
                      <span className="font-medium">{k.name}</span>
                      <span className="ml-2 font-mono text-xs text-zinc-400">{k.keyPrefix}…</span>
                      {k.revokedAt && (
                        <span className="ml-2 rounded bg-red-900/50 px-1.5 py-0.5 text-[10px] text-red-300">
                          REVOKED
                        </span>
                      )}
                    </div>
                    {!k.revokedAt && (
                      <button
                        onClick={async () => {
                          await api.revokeApiKey(k.id);
                          await loadKeys();
                        }}
                        className="text-xs text-red-400 hover:text-red-300"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <div className="mb-2 flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold">Kick-start a Coding Agent</h2>
                  <p className="text-xs text-zinc-400">
                    Paste this line into Claude Code, Codex, Cursor, pi, or OpenCode to install the skill and connect to this registry.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="copy-agent-prompt-btn"
                  onClick={() => copyText("agent-prompt", agentKickstartPrompt)}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  {copiedId === "agent-prompt" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === "agent-prompt" ? "Copied" : "Copy prompt"}
                </button>
              </div>
              <pre
                data-testid="agent-kickstart-prompt"
                className="overflow-x-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs text-indigo-200 whitespace-pre-wrap break-words"
              >
                {agentKickstartPrompt}
              </pre>
              <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-300">
                <code className="truncate">{skillInstallCmd}</code>
                <button
                  type="button"
                  onClick={() => copyText("skill-cmd", skillInstallCmd)}
                  className="flex shrink-0 items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-200 hover:bg-zinc-700"
                >
                  {copiedId === "skill-cmd" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedId === "skill-cmd" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <h2 className="mb-2 text-base font-semibold">Quick Setup for Personal Coding Agents</h2>
              <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-4 font-mono text-xs text-zinc-300">
{`# CLI (pi / Codex / shell agents)
printf '%s' 'oa_live_YOUR_KEY' | oa login --url ${config.publicBaseUrl} --key-stdin
oa push ./dashboard.html --title "My Dashboard" --visibility unlisted --json

# MCP Server (Claude Code, Cursor, or pi MCP, from a built repo checkout)
OA_API_URL=${config.publicBaseUrl} OA_API_KEY=oa_live_YOUR_KEY node /path/to/open-artifacts/packages/mcp/dist/bin.js`}
              </pre>
            </div>
          </div>
        )}
      </main>

      {showCreate && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl"
          >
            <h2 className="mb-4 text-lg font-semibold">Publish New Artifact</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Artifact title"
                data-testid="create-title"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm sm:col-span-1"
                required
              />
              <select
                value={newFormat}
                data-testid="create-format"
                onChange={(e) => {
                  const fmt = e.target.value as ArtifactFormat;
                  setNewFormat(fmt);
                  setNewFilePath(STARTER_CONTENT[fmt].file);
                  setNewContent(STARTER_CONTENT[fmt].content);
                }}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
              >
                <option value="html">HTML</option>
                <option value="react">React / TSX</option>
                <option value="markdown">Markdown</option>
                <option value="svg">SVG</option>
                <option value="mermaid">Mermaid</option>
              </select>
              <select
                value={newVis}
                onChange={(e) => setNewVis(e.target.value as ArtifactVisibility)}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
              >
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
                <option value="private">Private</option>
              </select>
            </div>
            <input
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              className="mt-3 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs"
            />
            <textarea
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              data-testid="create-content"
              rows={10}
              className="mt-2 w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
            />
            {createErr && <p className="mt-2 text-xs text-red-400">{createErr}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-zinc-700 px-4 py-2 text-sm text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="create-submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
              >
                Publish
              </button>
            </div>
          </form>
        </div>
      )}

      {shareTarget && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
            <h2 className="mb-1 text-lg font-semibold">Share Links — {shareTarget.title}</h2>
            <p className="mb-4 text-xs text-zinc-400">
              Create revocable links with optional passcodes.
            </p>
            <form onSubmit={handleCreateShare} className="mb-4 flex flex-wrap gap-2">
              <input
                value={shareLabel}
                onChange={(e) => setShareLabel(e.target.value)}
                placeholder="Label"
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
              />
              <input
                value={sharePasscode}
                onChange={(e) => setSharePasscode(e.target.value)}
                placeholder="Optional passcode"
                className="w-40 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white"
              >
                Add
              </button>
            </form>
            <div className="max-h-60 space-y-2 overflow-y-auto">
              {shares.map((s) => {
                const url = `${window.location.origin}/s/${s.token}`;
                return (
                  <div
                    key={s.id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 pr-2">
                      <p className="font-medium text-zinc-200">
                        {s.label} {s.hasPasscode ? "🔒" : ""}{" "}
                        {s.pinnedVersion ? `(v${s.pinnedVersion})` : "(latest)"}
                        {s.revokedAt ? " [REVOKED]" : ""}
                      </p>
                      <p className="truncate font-mono text-zinc-500">{url}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => copyText(s.id, url)}
                        className="rounded bg-zinc-800 p-1.5 text-zinc-300"
                      >
                        {copiedId === s.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                      {!s.revokedAt && (
                        <button
                          onClick={() => void handleRevokeShare(s.id)}
                          className="rounded bg-zinc-800 px-2 py-1 text-red-400 hover:bg-zinc-700"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                onClick={() => setShareTarget(null)}
                className="rounded-lg border border-zinc-700 px-4 py-1.5 text-sm text-zinc-300"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
