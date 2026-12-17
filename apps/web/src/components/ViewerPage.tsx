import hljs from "highlight.js";
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Download,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Smartphone,
  Tablet
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  ApiError,
  type Artifact,
  type ArtifactVersion,
  type SourceFileView,
  api
} from "../api";
import { ArtifactRenderer } from "./ArtifactRenderer";

interface ViewerPageProps {
  mode: "slug" | "share";
  idOrToken: string;
  initialVersion?: number;
  separatePreviewOrigin: boolean;
  onNavigateHome: () => void;
}

export function ViewerPage({
  mode,
  idOrToken,
  initialVersion,
  separatePreviewOrigin,
  onNavigateHome
}: ViewerPageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [passcodeError, setPasscodeError] = useState<string | null>(null);

  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [activeVersion, setActiveVersion] = useState<ArtifactVersion | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [sourceFiles, setSourceFiles] = useState<SourceFileView[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>("");

  const [viewport, setViewport] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [showSource, setShowSource] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<number | undefined>(initialVersion);

  const loadData = async (versionOverride?: number) => {
    setLoading(true);
    setError(null);
    try {
      if (mode === "share") {
        const res = await api.resolveShare(idOrToken);
        if (res.status === "locked") {
          setLocked(true);
          setLoading(false);
          return;
        }
        setLocked(false);
        setArtifact(res.artifact);
        setVersions(res.versions);
        setActiveVersion(res.activeVersion);
        setPreviewUrl(res.previewUrl ?? "");
        if (res.artifact && res.activeVersion) {
          const filesRes = await api.getVersionFiles(
            res.artifact.id,
            res.activeVersion.versionNumber,
            idOrToken
          );
          setSourceFiles(filesRes.files);
          setSelectedFile(filesRes.files[0]?.path ?? "");
        }
      } else {
        const res = await api.getArtifactDetail(idOrToken, versionOverride ?? selectedVersion);
        setLocked(false);
        setArtifact(res.artifact);
        setVersions(res.versions);
        setActiveVersion(res.activeVersion);
        setPreviewUrl(res.previewUrl);
        const filesRes = await api.getVersionFiles(
          res.artifact.id,
          res.activeVersion.versionNumber
        );
        setSourceFiles(filesRes.files);
        setSelectedFile(filesRes.files[0]?.path ?? "");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load artifact");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(initialVersion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, idOrToken, initialVersion]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasscodeError(null);
    try {
      await api.unlockShare(idOrToken, passcode);
      setPasscode("");
      await loadData();
    } catch (err) {
      setPasscodeError(err instanceof ApiError ? err.message : "Invalid passcode");
    }
  };

  const handleVersionChange = async (v: number) => {
    setSelectedVersion(v);
    if (mode === "slug") {
      const url = new URL(window.location.href);
      url.searchParams.set("v", String(v));
      window.history.replaceState({}, "", url.toString());
      await loadData(v);
    }
  };

  const handleCopyUrl = () => {
    void navigator.clipboard?.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Loading artifact...
      </div>
    );
  }

  if (locked) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 p-4">
        <form
          onSubmit={handleUnlock}
          data-testid="passcode-form"
          className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-xl"
        >
          <div className="mb-4 flex items-center gap-2 text-indigo-400">
            <Lock className="h-5 w-5" />
            <h1 className="text-lg font-semibold text-zinc-100">Passcode Protected</h1>
          </div>
          <p className="mb-4 text-sm text-zinc-400">
            Enter the share passcode to unlock and preview this artifact.
          </p>
          <input
            type="password"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="Enter passcode"
            data-testid="passcode-input"
            className="mb-3 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            required
          />
          {passcodeError && (
            <p data-testid="passcode-error" className="mb-3 text-xs text-red-400">
              {passcodeError}
            </p>
          )}
          <button
            type="submit"
            data-testid="passcode-submit"
            className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
          >
            Unlock Artifact
          </button>
        </form>
      </div>
    );
  }

  if (error || !artifact || !activeVersion) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-zinc-950 p-6 text-center">
        <p data-testid="viewer-error" className="text-lg font-medium text-red-400">
          {error ?? "Artifact not found"}
        </p>
        <button
          onClick={onNavigateHome}
          className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
        >
          Back to Registry
        </button>
      </div>
    );
  }

  const downloadUrl = `/api/v1/artifacts/${encodeURIComponent(artifact.id)}/versions/${activeVersion.versionNumber}/download${mode === "share" ? `?shareToken=${encodeURIComponent(idOrToken)}` : ""}`;
  const currentSource = sourceFiles.find((f) => f.path === selectedFile) ?? sourceFiles[0];
  const highlightedSource = currentSource?.content
    ? hljs.highlightAuto(currentSource.content).value
    : "";

  return (
    <div className="flex h-screen flex-col bg-zinc-950 text-zinc-100">
      {!fullscreen && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-950 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateHome}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="Back to dashboard"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <h1 data-testid="artifact-title" className="text-sm font-semibold text-zinc-100">
                  {artifact.title}
                </h1>
                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[11px] uppercase text-indigo-300">
                  {artifact.format}
                </span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
                  {artifact.visibility}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {versions.length > 0 && (
              <select
                data-testid="version-selector"
                value={activeVersion.versionNumber}
                onChange={(e) => void handleVersionChange(Number(e.target.value))}
                disabled={mode === "share" && versions.length === 1}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-mono text-zinc-200"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.versionNumber}>
                    v{v.versionNumber}
                  </option>
                ))}
              </select>
            )}

            {(artifact.format === "html" || artifact.format === "react") && (
              <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
                <button
                  data-testid="viewport-desktop"
                  onClick={() => setViewport("desktop")}
                  className={`rounded p-1 ${viewport === "desktop" ? "bg-zinc-700 text-white" : "text-zinc-400"}`}
                  title="Desktop viewport"
                >
                  <Monitor className="h-3.5 w-3.5" />
                </button>
                <button
                  data-testid="viewport-tablet"
                  onClick={() => setViewport("tablet")}
                  className={`rounded p-1 ${viewport === "tablet" ? "bg-zinc-700 text-white" : "text-zinc-400"}`}
                  title="Tablet viewport"
                >
                  <Tablet className="h-3.5 w-3.5" />
                </button>
                <button
                  data-testid="viewport-mobile"
                  onClick={() => setViewport("mobile")}
                  className={`rounded p-1 ${viewport === "mobile" ? "bg-zinc-700 text-white" : "text-zinc-400"}`}
                  title="Mobile viewport"
                >
                  <Smartphone className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <button
              data-testid="toggle-source"
              onClick={() => setShowSource((s) => !s)}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                showSource
                  ? "border-indigo-500 bg-indigo-600/20 text-indigo-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              <Code2 className="h-3.5 w-3.5" /> Source
            </button>

            <a
              href={downloadUrl}
              data-testid="download-zip"
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5" /> ZIP
            </a>

            <button
              onClick={handleCopyUrl}
              className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy Link"}
            </button>

            <button
              onClick={() => setFullscreen(true)}
              className="rounded-lg border border-zinc-700 bg-zinc-900 p-1.5 text-zinc-400 hover:text-zinc-100"
              title="Fullscreen"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>
      )}

      <div className="relative flex flex-1 overflow-hidden">
        {fullscreen && (
          <button
            onClick={() => setFullscreen(false)}
            className="absolute right-4 top-4 z-30 rounded-lg border border-zinc-700 bg-zinc-900/90 p-2 text-zinc-200 shadow-lg hover:bg-zinc-800"
            title="Exit fullscreen"
          >
            <Minimize2 className="h-4 w-4" />
          </button>
        )}

        <main className="flex-1 overflow-hidden">
          <ArtifactRenderer
            format={artifact.format}
            previewUrl={previewUrl}
            sourceFiles={sourceFiles}
            entryFile={activeVersion.entryFile}
            separatePreviewOrigin={separatePreviewOrigin}
            viewport={viewport}
          />
        </main>

        {showSource && (
          <aside
            data-testid="source-drawer"
            className="flex w-[440px] max-w-[50vw] flex-col border-l border-zinc-800 bg-zinc-950"
          >
            <div className="flex items-center gap-2 overflow-x-auto border-b border-zinc-800 bg-zinc-900/60 px-3 py-2">
              {sourceFiles.map((f) => (
                <button
                  key={f.path}
                  onClick={() => setSelectedFile(f.path)}
                  className={`whitespace-nowrap rounded px-2 py-1 font-mono text-xs ${
                    selectedFile === f.path
                      ? "bg-indigo-600 text-white"
                      : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f.path}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed">
              {currentSource?.isBinary ? (
                <p className="text-zinc-400">
                  Binary file ({currentSource.contentType}, {currentSource.bytes} bytes)
                </p>
              ) : (
                <pre>
                  <code
                    className="hljs"
                    dangerouslySetInnerHTML={{ __html: highlightedSource }}
                  />
                </pre>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
