import type * as http from "node:http";
import { describe, expect, it } from "vitest";
import { assertProductionConfigSafety } from "./config.js";
import { resolveAllowedCorsOrigin, resolveClientIp } from "./server.js";

function fakeReq(remoteAddress: string | undefined, xff?: string | string[]): http.IncomingMessage {
  return {
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
    socket: { remoteAddress }
  } as unknown as http.IncomingMessage;
}

describe("resolveClientIp", () => {
  it("ignores X-Forwarded-For when trustProxy is false", () => {
    const req = fakeReq("10.0.0.2", "203.0.113.9");
    expect(resolveClientIp(req, false)).toBe("10.0.0.2");
  });

  it("uses rightmost X-Forwarded-For entry when trustProxy is true", () => {
    const req = fakeReq("172.18.0.3", "198.51.100.1, 203.0.113.42");
    expect(resolveClientIp(req, true)).toBe("203.0.113.42");
  });

  it("falls back to socket remoteAddress when header is absent", () => {
    const req = fakeReq("172.18.0.3");
    expect(resolveClientIp(req, true)).toBe("172.18.0.3");
  });

  it("returns unknown when both header and remoteAddress are missing", () => {
    const req = fakeReq(undefined);
    expect(resolveClientIp(req, true)).toBe("unknown");
  });
});

describe("resolveAllowedCorsOrigin", () => {
  it("allows configured publicBaseUrl and previewOrigin", () => {
    expect(
      resolveAllowedCorsOrigin(
        "https://artifacts.example.com",
        "https://artifacts.example.com",
        "https://preview.example.com"
      )
    ).toBe("https://artifacts.example.com");
    expect(
      resolveAllowedCorsOrigin(
        "https://preview.example.com",
        "https://artifacts.example.com",
        "https://preview.example.com"
      )
    ).toBe("https://preview.example.com");
  });

  it("rejects arbitrary third-party origins", () => {
    expect(
      resolveAllowedCorsOrigin(
        "https://evil.example",
        "https://artifacts.example.com",
        "https://preview.example.com"
      )
    ).toBeNull();
  });
});

describe("assertProductionConfigSafety", () => {
  it("allows defaults outside NODE_ENV=production", () => {
    expect(() =>
      assertProductionConfigSafety({
        nodeEnv: "development",
        authMode: "local",
        hasSessionSecret: false,
        sessionSecret: "random",
        hasPreviewSigningSecret: false,
        previewSigningSecret: "random",
        hasBootstrapPassword: false,
        bootstrapOwnerPassword: "changeme123"
      })
    ).not.toThrow();
  });

  it("rejects default or missing secrets in NODE_ENV=production", () => {
    expect(() =>
      assertProductionConfigSafety({
        nodeEnv: "production",
        authMode: "local",
        hasSessionSecret: false,
        sessionSecret: "random",
        hasPreviewSigningSecret: true,
        previewSigningSecret: "replace-with-32-byte-random-hex",
        hasBootstrapPassword: true,
        bootstrapOwnerPassword: "changeme123"
      })
    ).toThrow(/Refusing to start in NODE_ENV=production/);
  });

  it("accepts explicit non-placeholder secrets in NODE_ENV=production", () => {
    expect(() =>
      assertProductionConfigSafety({
        nodeEnv: "production",
        authMode: "local",
        hasSessionSecret: true,
        sessionSecret: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        hasPreviewSigningSecret: true,
        previewSigningSecret: "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5",
        hasBootstrapPassword: true,
        bootstrapOwnerPassword: "super-strong-unique-password-99"
      })
    ).not.toThrow();
  });
});
