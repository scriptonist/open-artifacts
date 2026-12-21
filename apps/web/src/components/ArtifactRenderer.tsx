import DOMPurify from "dompurify";
import hljs from "highlight.js";
import katex from "katex";
import { Download, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { Marked } from "marked";
import mermaid from "mermaid";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ArtifactFormat, SourceFileView } from "../api";

mermaid.initialize({
  startOnLoad: false,
  theme: "dark",
  securityLevel: "strict"
});

interface RendererProps {
  format: ArtifactFormat;
  previewUrl: string;
  sourceFiles: SourceFileView[];
  entryFile: string;
  separatePreviewOrigin: boolean;
  viewport: "desktop" | "tablet" | "mobile";
}

function renderMathInMarkdown(md: string): string {
  // Display math $$...$$
  let out = md.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    try {
      return `<div class="my-3 overflow-x-auto">${katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false })}</div>`;
    } catch {
      return expr;
    }
  });
  // Inline math $...$
  out = out.replace(/(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g, (_m, expr: string) => {
    try {
      return katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false });
    } catch {
      return expr;
    }
  });
  return out;
}

function MarkdownViewer({ content }: { content: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const uid = useId().replace(/:/g, "");

  const html = useMemo(() => {
    const marked = new Marked({ gfm: true, breaks: false });
    const withMath = renderMathInMarkdown(content);
    const renderer = new marked.Renderer();
    renderer.code = ({ text, lang }) => {
      if (lang?.toLowerCase() === "mermaid") {
        const encoded = encodeURIComponent(text);
        return `<div class="oa-mermaid-block my-4 flex justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-4" data-mermaid="${encoded}"></div>`;
      }
      const highlighted =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(text, { language: lang }).value
          : hljs.highlightAuto(text).value;
      return `<pre><code class="hljs">${highlighted}</code></pre>`;
    };
    const rawHtml = marked.parse(withMath, { renderer }) as string;
    return DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
      FORBID_TAGS: [
        "script",
        "style",
        "iframe",
        "object",
        "embed",
        "form",
        "input",
        "textarea",
        "button",
        "foreignObject"
      ]
    });
  }, [content]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const blocks = el.querySelectorAll<HTMLDivElement>(".oa-mermaid-block");
    blocks.forEach((block, idx) => {
      const code = decodeURIComponent(block.dataset.mermaid ?? "");
      if (!code) return;
      void mermaid
        .render(`oa_md_mmd_${uid}_${idx}`, code)
        .then(({ svg }) => {
          block.innerHTML = svg;
        })
        .catch((err) => {
          block.textContent = `Mermaid render error: ${String(err)}`;
        });
    });
  }, [html, uid]);

  return (
    <div
      ref={containerRef}
      data-testid="markdown-viewer"
      className="oa-markdown mx-auto max-w-4xl px-8 py-8 text-zinc-100"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function MermaidViewer({ content }: { content: string }) {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const uid = useId().replace(/:/g, "");

  useEffect(() => {
    let active = true;
    void mermaid
      .render(`oa_mmd_${uid}`, content)
      .then((res) => {
        if (active) {
          setSvg(res.svg);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [content, uid]);

  const downloadSvg = () => {
    const blob = new Blob([svg], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "diagram.svg";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col" data-testid="mermaid-viewer">
      <div className="flex items-center justify-end gap-2 border-b border-zinc-800 bg-zinc-900/60 px-4 py-2 text-xs">
        <button onClick={() => setZoom((z) => Math.max(0.25, z - 0.2))} className="rounded p-1.5 hover:bg-zinc-800" title="Zoom out">
          <ZoomOut className="h-4 w-4" />
        </button>
        <span className="w-12 text-center font-mono text-zinc-400">{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom((z) => Math.min(3, z + 0.2))} className="rounded p-1.5 hover:bg-zinc-800" title="Zoom in">
          <ZoomIn className="h-4 w-4" />
        </button>
        <button onClick={() => setZoom(1)} className="rounded p-1.5 hover:bg-zinc-800" title="Reset zoom">
          <RotateCcw className="h-4 w-4" />
        </button>
        <button onClick={downloadSvg} className="ml-2 flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 hover:bg-zinc-700">
          <Download className="h-3.5 w-3.5" /> Export SVG
        </button>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-auto p-8">
        {error ? (
          <pre className="rounded border border-red-800 bg-red-950/60 p-4 text-sm text-red-300">{error}</pre>
        ) : (
          <div
            style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
            className="transition-transform"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
      </div>
    </div>
  );
}

function SvgViewer({ content }: { content: string }) {
  const [zoom, setZoom] = useState(1);
  const [bg, setBg] = useState<"checker" | "dark" | "light">("checker");
  const sanitizedSvg = useMemo(
    () =>
      DOMPurify.sanitize(content, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"]
      }),
    [content]
  );

  const bgClass =
    bg === "checker" ? "checkerboard" : bg === "light" ? "bg-white" : "bg-zinc-950";

  return (
    <div className="flex h-full flex-col" data-testid="svg-viewer">
      <div className="flex items-center justify-end gap-2 border-b border-zinc-800 bg-zinc-900/60 px-4 py-2 text-xs">
        <div className="mr-auto flex items-center gap-1">
          {(["checker", "dark", "light"] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setBg(mode)}
              className={`rounded px-2 py-1 capitalize ${bg === mode ? "bg-indigo-600 text-white" : "bg-zinc-800 text-zinc-300"}`}
            >
              {mode}
            </button>
          ))}
        </div>
        <button onClick={() => setZoom((z) => Math.max(0.25, z - 0.2))} className="rounded p-1.5 hover:bg-zinc-800">
          <ZoomOut className="h-4 w-4" />
        </button>
        <span className="w-12 text-center font-mono text-zinc-400">{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom((z) => Math.min(4, z + 0.2))} className="rounded p-1.5 hover:bg-zinc-800">
          <ZoomIn className="h-4 w-4" />
        </button>
        <button onClick={() => setZoom(1)} className="rounded p-1.5 hover:bg-zinc-800">
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>
      <div className={`flex flex-1 items-center justify-center overflow-auto p-8 ${bgClass}`}>
        <div
          style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
          className="transition-transform"
          dangerouslySetInnerHTML={{ __html: sanitizedSvg }}
        />
      </div>
    </div>
  );
}

export function ArtifactRenderer({
  format,
  previewUrl,
  sourceFiles,
  entryFile,
  separatePreviewOrigin,
  viewport
}: RendererProps) {
  const entrySource =
    sourceFiles.find((f) => f.path === entryFile)?.content ??
    sourceFiles[0]?.content ??
    "";

  if (format === "markdown") {
    return (
      <div className="h-full overflow-auto bg-zinc-950">
        <MarkdownViewer content={entrySource} />
      </div>
    );
  }
  if (format === "mermaid") {
    return <MermaidViewer content={entrySource} />;
  }
  if (format === "svg") {
    return <SvgViewer content={entrySource} />;
  }

  const widthClass =
    viewport === "mobile"
      ? "w-[390px] max-w-full shadow-2xl border-x border-zinc-800"
      : viewport === "tablet"
        ? "w-[768px] max-w-full shadow-2xl border-x border-zinc-800"
        : "w-full";

  // CRITICAL SECURITY ISOLATION:
  // On same-origin fallback (no PREVIEW_ORIGIN), strictly OMIT `allow-same-origin`
  // so untrusted JS runs in an opaque `null` origin and cannot touch control-plane cookies/API.
  const sandboxAttr = separatePreviewOrigin
    ? "allow-scripts allow-forms allow-downloads allow-popups allow-same-origin"
    : "allow-scripts allow-forms allow-downloads allow-popups";

  return (
    <div className="flex h-full w-full justify-center bg-zinc-900">
      <iframe
        data-testid="artifact-iframe"
        title="Artifact Preview"
        src={previewUrl}
        sandbox={sandboxAttr}
        referrerPolicy="no-referrer"
        className={`h-full bg-white transition-all ${widthClass}`}
      />
    </div>
  );
}
