import { Effect } from "effect";
import { loadServerConfig } from "./config.js";
import { startOpenArtifactsServer } from "./server.js";

async function main() {
  const cfg = await Effect.runPromise(loadServerConfig);
  const running = await startOpenArtifactsServer(cfg);

  console.log(
    JSON.stringify({
      level: "info",
      msg: "Open Artifacts server started",
      url: running.baseUrl,
      port: running.port,
      storageDriver: cfg.storageDriver,
      dbDriver: cfg.dbDriver,
      authMode: cfg.authMode,
      previewOrigin: cfg.previewOrigin ?? "same-origin-sandbox"
    })
  );

  const shutdown = async (signal: string) => {
    console.log(JSON.stringify({ level: "info", msg: `Received ${signal}, shutting down` }));
    await running.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[open-artifacts] fatal startup error:", err);
  process.exit(1);
});
