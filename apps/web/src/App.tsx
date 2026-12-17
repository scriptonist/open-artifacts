import { useCallback, useEffect, useState } from "react";
import { type AuthMe, type PublicConfig, api } from "./api";
import { DashboardPage } from "./components/DashboardPage";
import { ViewerPage } from "./components/ViewerPage";

type Route =
  | { kind: "home" }
  | { kind: "artifact"; slug: string; version?: number }
  | { kind: "share"; token: string };

function parseLocation(): Route {
  const path = window.location.pathname;
  const search = new URLSearchParams(window.location.search);
  const artMatch = path.match(/^\/a\/([^/]+)$/);
  if (artMatch && artMatch[1]) {
    const v = search.get("v");
    return {
      kind: "artifact",
      slug: decodeURIComponent(artMatch[1]),
      version: v ? Number(v) : undefined
    };
  }
  const shareMatch = path.match(/^\/s\/([^/]+)$/);
  if (shareMatch && shareMatch[1]) {
    return { kind: "share", token: decodeURIComponent(shareMatch[1]) };
  }
  return { kind: "home" };
}

export function App() {
  const [route, setRoute] = useState<Route>(parseLocation);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [me, setMe] = useState<AuthMe>({ authenticated: false, principal: null });

  const refreshAuth = useCallback(async () => {
    const [cfg, auth] = await Promise.all([api.getConfig(), api.getMe()]);
    setConfig(cfg);
    setMe(auth);
  }, []);

  useEffect(() => {
    void refreshAuth();
    const onPop = () => setRoute(parseLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [refreshAuth]);

  const navigate = (path: string) => {
    window.history.pushState({}, "", path);
    setRoute(parseLocation());
  };

  if (!config) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Initializing Open Artifacts...
      </div>
    );
  }

  if (route.kind === "artifact") {
    return (
      <ViewerPage
        mode="slug"
        idOrToken={route.slug}
        initialVersion={route.version}
        separatePreviewOrigin={config.previewOrigin !== null}
        onNavigateHome={() => navigate("/")}
      />
    );
  }

  if (route.kind === "share") {
    return (
      <ViewerPage
        mode="share"
        idOrToken={route.token}
        separatePreviewOrigin={config.previewOrigin !== null}
        onNavigateHome={() => navigate("/")}
      />
    );
  }

  return (
    <DashboardPage
      config={config}
      me={me}
      onAuthChanged={() => void refreshAuth()}
      onOpenArtifact={(slug) => navigate(`/a/${encodeURIComponent(slug)}`)}
    />
  );
}
