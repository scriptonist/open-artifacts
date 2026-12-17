import * as path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname);

export default defineConfig({
  resolve: {
    alias: {
      "@open-artifacts/domain": path.join(root, "packages/domain/src/index.ts"),
      "@open-artifacts/core": path.join(root, "packages/core/src/index.ts"),
      "@open-artifacts/adapter-storage-fs": path.join(root, "packages/adapter-storage-fs/src/index.ts"),
      "@open-artifacts/adapter-storage-s3": path.join(root, "packages/adapter-storage-s3/src/index.ts"),
      "@open-artifacts/adapter-db-sql": path.join(root, "packages/adapter-db-sql/src/index.ts"),
      "@open-artifacts/adapter-compiler": path.join(root, "packages/adapter-compiler/src/index.ts"),
      "@open-artifacts/adapter-auth": path.join(root, "packages/adapter-auth/src/index.ts"),
      "@open-artifacts/sdk": path.join(root, "packages/sdk/src/index.ts"),
      "@open-artifacts/cli": path.join(root, "packages/cli/src/index.ts"),
      "@open-artifacts/mcp": path.join(root, "packages/mcp/src/index.ts"),
      "@open-artifacts/server": path.join(root, "apps/server/src/index.ts"),
      "@modelcontextprotocol/sdk/client/index.js": path.join(
        root,
        "packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js"
      ),
      "@modelcontextprotocol/sdk/client/stdio.js": path.join(
        root,
        "packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js"
      ),
      fflate: path.join(root, "packages/core/node_modules/fflate/esm/index.mjs")
    }
  },
  test: {
    include: [
      "packages/**/*.test.ts",
      "apps/server/**/*.test.ts",
      "tests/property/**/*.test.ts",
      "tests/e2e/**/*.test.ts"
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/e2e/**/*.spec.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
});
