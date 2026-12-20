import type * as http from "node:http";
import { describe, expect, it } from "vitest";
import { resolveClientIp } from "./server.js";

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
