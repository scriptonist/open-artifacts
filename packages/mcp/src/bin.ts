#!/usr/bin/env node
import { startHttpMcp, startStdioMcp } from "./index.js";

async function main() {
  const baseUrl = process.env.OA_API_URL;
  const apiKey = process.env.OA_API_KEY;
  if (!baseUrl || !apiKey) {
    console.error("Error: OA_API_URL and OA_API_KEY environment variables are required.");
    process.exit(1);
  }

  const httpFlag = process.argv.includes("--http");
  if (httpFlag) {
    const portIdx = process.argv.indexOf("--port");
    const port = portIdx >= 0 && process.argv[portIdx + 1] ? Number(process.argv[portIdx + 1]) : 3100;
    await startHttpMcp({ baseUrl, apiKey }, port);
    console.error(`[open-artifacts-mcp] Streamable HTTP MCP server listening on http://127.0.0.1:${port}/mcp`);
  } else {
    await startStdioMcp({ baseUrl, apiKey });
  }
}

main().catch((err) => {
  console.error("[open-artifacts-mcp] fatal:", err);
  process.exit(1);
});
