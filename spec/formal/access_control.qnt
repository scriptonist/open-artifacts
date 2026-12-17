// Formal Specification: Open Artifacts Access Control, Sharing & Preview Isolation
// Checked via: quint typecheck / quint test / quint run --invariant=allInvariants / quint verify
module access_control {
  type UserId = str
  type ArtifactId = str
  type ShareId = str
  type KeyId = str
  type Scope = str
  type Visibility = str // "private" | "unlisted" | "public"
  type OptVersion = NoPin | Pinned(int)
  type OptPasscode = NoPasscode | HasPasscode(str)

  type Artifact = {
    id: ArtifactId,
    owner: UserId,
    visibility: Visibility,
    latestVersion: int,
    deleted: bool
  }

  type ShareLink = {
    id: ShareId,
    artifactId: ArtifactId,
    pinnedVersion: OptVersion,
    passcode: OptPasscode,
    expiresAt: int, // -1 means never expires
    revoked: bool
  }

  type ApiKey = {
    id: KeyId,
    owner: UserId,
    scopes: Set[Scope],
    expiresAt: int, // -1 means never expires
    revoked: bool
  }

  type PreviewToken = {
    artifactId: ArtifactId,
    version: int,
    expiresAt: int
  }

  type AuthEvent = {
    kind: str,        // "read_artifact" | "api_action" | "preview_read"
    authorized: bool,
    artifactId: ArtifactId,
    resolvedVersion: int,
    usedShareId: str,
    usedKeyId: str,
    requiredScope: str,
    atTime: int
  }

  pure val USERS: Set[UserId] = Set("owner", "member")
  pure val ARTIFACTS: Set[ArtifactId] = Set("art1", "art2")
  pure val SHARES: Set[ShareId] = Set("sh1", "sh2")
  pure val KEYS: Set[KeyId] = Set("k1", "k2")
  pure val SCOPES: Set[Scope] = Set("artifacts:read", "artifacts:write", "artifacts:delete", "shares:write")
  pure val VISIBILITIES: Set[Visibility] = Set("private", "unlisted", "public")

  pure val NO_EVENT: AuthEvent = {
    kind: "none",
    authorized: false,
    artifactId: "",
    resolvedVersion: 0,
    usedShareId: "",
    usedKeyId: "",
    requiredScope: "",
    atTime: 0
  }

  var clock: int
  var artifacts: ArtifactId -> Artifact
  var shares: ShareId -> ShareLink
  var apiKeys: KeyId -> ApiKey
  var unlockedShares: Set[ShareId]
  var previewTokens: Set[PreviewToken]
  var lastEvent: AuthEvent

  pure def isNotExpired(expiresAt: int, now: int): bool =
    expiresAt == -1 or now < expiresAt

  pure def shareActive(sh: ShareLink, now: int): bool =
    not(sh.revoked) and isNotExpired(sh.expiresAt, now)

  pure def shareUnlocked(sh: ShareLink, unlocked: Set[ShareId]): bool =
    match sh.passcode {
      | NoPasscode => true
      | HasPasscode(_) => unlocked.contains(sh.id)
    }

  pure def keyActive(k: ApiKey, now: int): bool =
    not(k.revoked) and isNotExpired(k.expiresAt, now)

  pure def resolveShareVersion(sh: ShareLink, art: Artifact): int =
    match sh.pinnedVersion {
      | NoPin => art.latestVersion
      | Pinned(v) => v
    }

  action init = all {
    clock' = 0,
    artifacts' = Map(
      "art1" -> { id: "art1", owner: "owner", visibility: "private", latestVersion: 1, deleted: false },
      "art2" -> { id: "art2", owner: "owner", visibility: "public", latestVersion: 1, deleted: false }
    ),
    shares' = Map(),
    apiKeys' = Map(
      "k1" -> { id: "k1", owner: "owner", scopes: Set("artifacts:read", "artifacts:write"), expiresAt: 5, revoked: false },
      "k2" -> { id: "k2", owner: "owner", scopes: Set("artifacts:read"), expiresAt: -1, revoked: false }
    ),
    unlockedShares' = Set(),
    previewTokens' = Set(),
    lastEvent' = NO_EVENT
  }

  action tick = all {
    clock < 10,
    clock' = clock + 1,
    artifacts' = artifacts,
    shares' = shares,
    apiKeys' = apiKeys,
    unlockedShares' = unlockedShares,
    previewTokens' = previewTokens,
    lastEvent' = NO_EVENT
  }

  action pushVersion(aid: ArtifactId): bool = {
    all {
      artifacts.keys().contains(aid),
      val art = artifacts.get(aid)
      all {
        not(art.deleted),
        art.latestVersion < 4,
        artifacts' = artifacts.put(aid, { ...art, latestVersion: art.latestVersion + 1 }),
        clock' = clock,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action setVisibility(aid: ArtifactId, vis: Visibility): bool = {
    all {
      artifacts.keys().contains(aid),
      val art = artifacts.get(aid)
      all {
        not(art.deleted),
        artifacts' = artifacts.put(aid, { ...art, visibility: vis }),
        clock' = clock,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action createShare(sid: ShareId, aid: ArtifactId, pin: OptVersion, pass: OptPasscode, ttl: int): bool = {
    all {
      not(shares.keys().contains(sid)),
      artifacts.keys().contains(aid),
      val art = artifacts.get(aid)
      val validPin = match pin {
        | NoPin => true
        | Pinned(v) => v >= 1 and v <= art.latestVersion
      }
      val exp = if (ttl == -1) -1 else clock + ttl
      all {
        not(art.deleted),
        validPin,
        shares' = shares.put(sid, {
          id: sid,
          artifactId: aid,
          pinnedVersion: pin,
          passcode: pass,
          expiresAt: exp,
          revoked: false
        }),
        clock' = clock,
        artifacts' = artifacts,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action unlockShare(sid: ShareId, candidate: str): bool = {
    all {
      shares.keys().contains(sid),
      val sh = shares.get(sid)
      val matches = match sh.passcode {
        | NoPasscode => true
        | HasPasscode(secret) => candidate == secret
      }
      all {
        shareActive(sh, clock),
        matches,
        unlockedShares' = unlockedShares.union(Set(sid)),
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        apiKeys' = apiKeys,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action revokeShare(sid: ShareId): bool = {
    all {
      shares.keys().contains(sid),
      val sh = shares.get(sid)
      all {
        shares' = shares.put(sid, { ...sh, revoked: true }),
        clock' = clock,
        artifacts' = artifacts,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action revokeApiKey(kid: KeyId): bool = {
    all {
      apiKeys.keys().contains(kid),
      val k = apiKeys.get(kid)
      all {
        apiKeys' = apiKeys.put(kid, { ...k, revoked: true }),
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens,
        lastEvent' = NO_EVENT
      }
    }
  }

  action anonymousResolveShare(sid: ShareId): bool = {
    all {
      shares.keys().contains(sid),
      val sh = shares.get(sid)
      val art = artifacts.get(sh.artifactId)
      val allowed = not(art.deleted) and shareActive(sh, clock) and shareUnlocked(sh, unlockedShares)
      val resolvedV = resolveShareVersion(sh, art)
      all {
        previewTokens' = if (allowed)
          previewTokens.union(Set({ artifactId: art.id, version: resolvedV, expiresAt: clock + 1 }))
        else
          previewTokens,
        lastEvent' = {
          kind: "read_artifact",
          authorized: allowed,
          artifactId: art.id,
          resolvedVersion: if (allowed) resolvedV else 0,
          usedShareId: sid,
          usedKeyId: "",
          requiredScope: "",
          atTime: clock
        },
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares
      }
    }
  }

  action anonymousReadSlug(aid: ArtifactId): bool = {
    all {
      artifacts.keys().contains(aid),
      val art = artifacts.get(aid)
      val allowed = not(art.deleted) and art.visibility == "public"
      all {
        previewTokens' = if (allowed)
          previewTokens.union(Set({ artifactId: art.id, version: art.latestVersion, expiresAt: clock + 1 }))
        else
          previewTokens,
        lastEvent' = {
          kind: "read_artifact",
          authorized: allowed,
          artifactId: art.id,
          resolvedVersion: if (allowed) art.latestVersion else 0,
          usedShareId: "",
          usedKeyId: "",
          requiredScope: "",
          atTime: clock
        },
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares
      }
    }
  }

  action apiKeyAction(kid: KeyId, reqScope: Scope, aid: ArtifactId): bool = {
    all {
      apiKeys.keys().contains(kid),
      artifacts.keys().contains(aid),
      val k = apiKeys.get(kid)
      val allowed = keyActive(k, clock) and k.scopes.contains(reqScope)
      all {
        lastEvent' = {
          kind: "api_action",
          authorized: allowed,
          artifactId: aid,
          resolvedVersion: 0,
          usedShareId: "",
          usedKeyId: kid,
          requiredScope: reqScope,
          atTime: clock
        },
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens
      }
    }
  }

  action previewRead(targetAid: ArtifactId, targetVersion: int): bool = {
    all {
      previewTokens.size() > 0,
      nondet tok = oneOf(previewTokens)
      val allowed = isNotExpired(tok.expiresAt, clock)
        and tok.artifactId == targetAid
        and tok.version == targetVersion
      all {
        lastEvent' = {
          kind: "preview_read",
          authorized: allowed,
          artifactId: targetAid,
          resolvedVersion: if (allowed) targetVersion else 0,
          usedShareId: "",
          usedKeyId: "",
          requiredScope: "",
          atTime: clock
        },
        clock' = clock,
        artifacts' = artifacts,
        shares' = shares,
        apiKeys' = apiKeys,
        unlockedShares' = unlockedShares,
        previewTokens' = previewTokens
      }
    }
  }

  action step = any {
    tick,
    { nondet aid = oneOf(ARTIFACTS); pushVersion(aid) },
    { nondet aid = oneOf(ARTIFACTS); nondet vis = oneOf(VISIBILITIES); setVisibility(aid, vis) },
    {
      nondet sid = oneOf(SHARES)
      nondet aid = oneOf(ARTIFACTS)
      nondet pin = oneOf(Set(NoPin, Pinned(1)))
      nondet pass = oneOf(Set(NoPasscode, HasPasscode("s3cr3t")))
      nondet ttl = oneOf(Set(-1, 2))
      createShare(sid, aid, pin, pass, ttl)
    },
    { nondet sid = oneOf(SHARES); nondet guess = oneOf(Set("s3cr3t", "wrong")); unlockShare(sid, guess) },
    { nondet sid = oneOf(SHARES); revokeShare(sid) },
    { nondet kid = oneOf(KEYS); revokeApiKey(kid) },
    { nondet sid = oneOf(SHARES); anonymousResolveShare(sid) },
    { nondet aid = oneOf(ARTIFACTS); anonymousReadSlug(aid) },
    { nondet kid = oneOf(KEYS); nondet sc = oneOf(SCOPES); nondet aid = oneOf(ARTIFACTS); apiKeyAction(kid, sc, aid) },
    {
      nondet aid = oneOf(ARTIFACTS)
      nondet v = oneOf(Set(1, 2, 3))
      previewRead(aid, v)
    }
  }

  // ==================== SAFETY & SECURITY INVARIANTS ====================

  val noUnauthorizedRead: bool =
    if (lastEvent.kind == "read_artifact" and lastEvent.authorized and lastEvent.atTime == clock) {
      val art = artifacts.get(lastEvent.artifactId)
      not(art.deleted) and (
        if (lastEvent.usedShareId == "")
          art.visibility == "public"
        else {
          val hasShare = shares.keys().contains(lastEvent.usedShareId)
          hasShare and (
            val sh = shares.get(lastEvent.usedShareId)
            sh.artifactId == art.id and shareActive(sh, clock) and shareUnlocked(sh, unlockedShares)
          )
        }
      )
    } else true

  val revocationIsImmediate: bool = {
    val shareOk =
      if (lastEvent.kind == "read_artifact" and lastEvent.authorized and lastEvent.usedShareId != "" and lastEvent.atTime == clock) {
        val sh = shares.get(lastEvent.usedShareId)
        not(sh.revoked) and isNotExpired(sh.expiresAt, clock)
      } else true
    val keyOk =
      if (lastEvent.kind == "api_action" and lastEvent.authorized and lastEvent.usedKeyId != "" and lastEvent.atTime == clock) {
        val k = apiKeys.get(lastEvent.usedKeyId)
        not(k.revoked) and isNotExpired(k.expiresAt, clock)
      } else true
    shareOk and keyOk
  }

  val pinnedShareImmutability: bool =
    if (lastEvent.kind == "read_artifact" and lastEvent.authorized and lastEvent.usedShareId != "") {
      val sh = shares.get(lastEvent.usedShareId)
      match sh.pinnedVersion {
        | NoPin => true
        | Pinned(v) => lastEvent.resolvedVersion == v
      }
    } else true

  val apiKeyScopeEnforcement: bool =
    if (lastEvent.kind == "api_action" and lastEvent.authorized)
      apiKeys.keys().contains(lastEvent.usedKeyId) and
      apiKeys.get(lastEvent.usedKeyId).scopes.contains(lastEvent.requiredScope)
    else
      true

  val previewTokenScopeConfinement: bool =
    if (lastEvent.kind == "preview_read" and lastEvent.authorized and lastEvent.atTime == clock)
      previewTokens.exists(t =>
        t.artifactId == lastEvent.artifactId and
        t.version == lastEvent.resolvedVersion and
        isNotExpired(t.expiresAt, clock)
      )
    else
      true

  val allInvariants: bool =
    noUnauthorizedRead and
    revocationIsImmediate and
    pinnedShareImmutability and
    apiKeyScopeEnforcement and
    previewTokenScopeConfinement

  // ==================== EXECUTABLE FORMAL TESTS ====================

  run privateSharePasscodeAndRevocationTest =
    init
      .then(anonymousReadSlug("art1"))
      .expect(not(lastEvent.authorized))
      .then(createShare("sh1", "art1", Pinned(1), HasPasscode("s3cr3t"), 3))
      .then(anonymousResolveShare("sh1"))
      .expect(not(lastEvent.authorized))
      .then(unlockShare("sh1", "s3cr3t"))
      .then(pushVersion("art1"))
      .then(anonymousResolveShare("sh1"))
      .expect(lastEvent.authorized and lastEvent.resolvedVersion == 1)
      .then(revokeShare("sh1"))
      .then(anonymousResolveShare("sh1"))
      .expect(not(lastEvent.authorized))
      .expect(allInvariants)

  run apiKeyScopeAndExpiryTest =
    init
      .then(apiKeyAction("k2", "artifacts:write", "art1"))
      .expect(not(lastEvent.authorized))
      .then(apiKeyAction("k1", "artifacts:write", "art1"))
      .expect(lastEvent.authorized)
      .then(tick).then(tick).then(tick).then(tick).then(tick)
      .then(apiKeyAction("k1", "artifacts:write", "art1"))
      .expect(not(lastEvent.authorized))
      .expect(allInvariants)
}
