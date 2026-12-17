import * as http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Effect, Schema } from "effect";
import { z } from "zod";
import { VersionNumber } from "@open-artifacts/domain";
import { OpenArtifactsClient, parseRelativeDurationToIso } from "@open-artifacts/sdk";

export interface McpConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
}

const fileSchema = z.object({
  path: z.string().min(1).describe("Relative file path inside bundle, e.g. index.html or App.tsx"),
  content: z.string().describe("File text content (or base64 if encoding is base64)"),
  encoding: z.enum(["utf8", "base64"]).optional()
});

export function createOpenArtifactsMcpServer(config: McpConfig): McpServer {
  const client = new OpenArtifactsClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey
  });

  const server = new McpServer({
    name: "open-artifacts",
    version: "0.1.0"
  });

  server.tool(
    "publish_artifact",
    "Publish a new interactive HTML, React/JSX, Markdown, SVG, or Mermaid artifact and return a live shareable URL.",
    {
      title: z.string().min(1),
      format: z.enum(["html", "react", "markdown", "svg", "mermaid"]),
      files: z.array(fileSchema).min(1),
      visibility: z.enum(["private", "unlisted", "public"]).optional().default("unlisted"),
      description: z.string().optional(),
      tags: z.array(z.string()).optional(),
      expiresIn: z.string().optional().describe("Optional expiry duration like 7d, 24h, or ISO-8601 timestamp"),
      passcode: z.string().min(4).optional().describe("Optional passcode to lock the share link")
    },
    async (args) => {
      const res = await Effect.runPromise(
        client.createArtifact({
          title: args.title,
          format: args.format,
          visibility: args.visibility,
          description: args.description,
          tags: args.tags,
          files: args.files,
          share:
            args.expiresIn || args.passcode
              ? {
                  expiresAt: args.expiresIn ? parseRelativeDurationToIso(args.expiresIn) : undefined,
                  passcode: args.passcode
                }
              : undefined
        })
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                id: res.artifact.id,
                slug: res.artifact.slug,
                version: res.version.versionNumber,
                viewUrl: res.viewUrl,
                shareUrl: res.shareUrl,
                previewUrl: res.previewUrl
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.tool(
    "update_artifact",
    "Publish the next immutable version (v2, v3, ...) to an existing artifact.",
    {
      artifactId: z.string().min(1).describe("Artifact ID or slug"),
      files: z.array(fileSchema).min(1),
      title: z.string().optional(),
      description: z.string().optional(),
      visibility: z.enum(["private", "unlisted", "public"]).optional()
    },
    async (args) => {
      const res = await Effect.runPromise(
        client.publishVersion(args.artifactId, {
          files: args.files,
          title: args.title,
          description: args.description,
          visibility: args.visibility
        })
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                id: res.artifact.id,
                slug: res.artifact.slug,
                version: res.version.versionNumber,
                viewUrl: res.viewUrl,
                shareUrl: res.shareUrl
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.tool(
    "list_artifacts",
    "List or search published artifacts in the registry.",
    {
      query: z.string().optional(),
      format: z.enum(["html", "react", "markdown", "svg", "mermaid"]).optional(),
      limit: z.number().int().min(1).max(100).optional()
    },
    async (args) => {
      const artifacts = await Effect.runPromise(
        client.listArtifacts({
          q: args.query,
          format: args.format,
          limit: args.limit
        })
      );
      return {
        content: [{ type: "text", text: JSON.stringify({ artifacts }, null, 2) }]
      };
    }
  );

  server.tool(
    "get_artifact",
    "Fetch artifact metadata, version history, and URLs.",
    {
      idOrSlug: z.string().min(1),
      version: z.number().int().min(1).optional()
    },
    async (args) => {
      const detail = await Effect.runPromise(client.getArtifact(args.idOrSlug, args.version));
      return {
        content: [{ type: "text", text: JSON.stringify(detail, null, 2) }]
      };
    }
  );

  server.tool(
    "create_share_link",
    "Create a share link for an artifact with optional version pinning, expiry, and passcode.",
    {
      artifactId: z.string().min(1),
      pinnedVersion: z.number().int().min(1).optional(),
      expiresIn: z.string().optional(),
      passcode: z.string().min(4).optional(),
      label: z.string().optional()
    },
    async (args) => {
      const res = await Effect.runPromise(
        client.createShareLink(args.artifactId, {
          pinnedVersion:
            args.pinnedVersion !== undefined
              ? Schema.decodeSync(VersionNumber)(args.pinnedVersion)
              : undefined,
          expiresAt: args.expiresIn ? parseRelativeDurationToIso(args.expiresIn) : undefined,
          passcode: args.passcode,
          label: args.label
        })
      );
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }]
      };
    }
  );

  server.tool(
    "revoke_share_link",
    "Immediately revoke an existing share link.",
    {
      artifactId: z.string().min(1),
      shareId: z.string().min(1)
    },
    async (args) => {
      await Effect.runPromise(client.revokeShareLink(args.artifactId, args.shareId));
      return {
        content: [{ type: "text", text: JSON.stringify({ revoked: true, shareId: args.shareId }) }]
      };
    }
  );

  server.tool(
    "delete_artifact",
    "Soft-delete an artifact from the registry.",
    {
      artifactId: z.string().min(1)
    },
    async (args) => {
      await Effect.runPromise(client.deleteArtifact(args.artifactId));
      return {
        content: [{ type: "text", text: JSON.stringify({ deleted: true, artifactId: args.artifactId }) }]
      };
    }
  );

  return server;
}

export async function startStdioMcp(config: McpConfig): Promise<void> {
  const server = createOpenArtifactsMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export async function startHttpMcp(config: McpConfig, port: number): Promise<http.Server> {
  const httpServer = http.createServer(async (req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const server = createOpenArtifactsMcpServer(config);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  await new Promise<void>((resolve) => httpServer.listen(port, "127.0.0.1", () => resolve()));
  return httpServer;
}
