import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ArtifactId, UserId, VersionNumber } from "@open-artifacts/domain";
import { makeAuthService } from "./index.js";

describe("AuthService cryptographic & token guarantees", () => {
  const auth = makeAuthService({
    sessionSecret: "test-session-secret-0123456789abcdef",
    previewSigningSecret: "test-preview-secret-fedcba9876543210"
  });

  it("hashes and verifies secrets with scrypt", async () => {
    const hash = await Effect.runPromise(auth.hashSecret("my-passcode-123"));
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await Effect.runPromise(auth.verifySecret("my-passcode-123", hash))).toBe(true);
    expect(await Effect.runPromise(auth.verifySecret("wrong-passcode", hash))).toBe(false);
  });

  it("scopes share unlock cookies strictly to their share token", () => {
    const now = 1_700_000_000_000;
    const cookie = auth.signShareUnlockCookie("tok_share_A", now);
    expect(auth.verifyShareUnlockCookie("tok_share_A", cookie, now + 1000)).toBe(true);
    expect(auth.verifyShareUnlockCookie("tok_share_B", cookie, now + 1000)).toBe(false);
    expect(auth.verifyShareUnlockCookie("tok_share_A", `${cookie}tampered`, now + 1000)).toBe(false);
  });

  it("verifies preview tokens and rejects expired or tampered tokens", async () => {
    const now = 1_700_000_000_000;
    const tok = auth.signPreviewToken({
      artifactId: Schema.decodeSync(ArtifactId)("art_demo1"),
      versionNumber: Schema.decodeSync(VersionNumber)(2),
      exp: Math.floor(now / 1000) + 60
    });

    const claims = await Effect.runPromise(auth.verifyPreviewToken(tok, now + 5_000));
    expect(claims.artifactId).toBe("art_demo1");
    expect(claims.versionNumber).toBe(2);

    const expired = await Effect.runPromise(
      Effect.either(auth.verifyPreviewToken(tok, now + 120_000))
    );
    expect(expired._tag).toBe("Left");

    const session = auth.signSessionCookie({
      userId: Schema.decodeSync(UserId)("usr_1234"),
      email: "a@b.com",
      role: "owner",
      exp: Math.floor(now / 1000) + 60
    });
    // Cross-secret token rejection: session cookie cannot pass as preview token
    const cross = await Effect.runPromise(Effect.either(auth.verifyPreviewToken(session, now)));
    expect(cross._tag).toBe("Left");
  });
});
