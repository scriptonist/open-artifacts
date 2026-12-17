// Formal Specification: Open Artifacts Concurrent Publish, Versioning & Storage Atomicity
// Models two concurrent agent publishers, upload-before-commit ordering, unique version constraints,
// mid-flight crashes, and orphan garbage collection.
module publish_protocol {
  type ActorId = str

  type StorageEntry = {
    version: int,
    nonce: int,
    contentHash: str
  }

  type ActorPhase =
    | Idle
    | ReadLatest(int)
    | UploadedBlob(StorageEntry)

  pure val ACTORS: Set[ActorId] = Set("agentA", "agentB")
  pure val HASHES: Set[str] = Set("hash_alpha", "hash_beta", "hash_gamma")

  var latestVersion: int
  var actorState: ActorId -> ActorPhase
  var committedHistory: int -> str // Ghost variable: remembers first committed hash per version
  var nextUploadNonce: int
  var storageEntries: Set[StorageEntry]
  var committedEntries: int -> StorageEntry

  action init = all {
    latestVersion' = 0,
    actorState' = Map("agentA" -> Idle, "agentB" -> Idle),
    committedHistory' = Map(),
    nextUploadNonce' = 1,
    storageEntries' = Set(),
    committedEntries' = Map()
  }

  // Step 1: Actor reads current latestVersion
  action startPublish(actor: ActorId): bool = all {
    actorState.get(actor) == Idle,
    latestVersion < 4,
    actorState' = actorState.put(actor, ReadLatest(latestVersion)),
    latestVersion' = latestVersion,
    committedHistory' = committedHistory,
    nextUploadNonce' = nextUploadNonce,
    storageEntries' = storageEntries,
    committedEntries' = committedEntries
  }

  action unchangedAll = all {
    latestVersion' = latestVersion,
    actorState' = actorState,
    committedHistory' = committedHistory,
    nextUploadNonce' = nextUploadNonce,
    storageEntries' = storageEntries,
    committedEntries' = committedEntries
  }

  // Step 2: Upload-before-commit! Actor writes nonce-isolated blobs to ArtifactStore
  action uploadBlobs(actor: ActorId, contentHash: str): bool = {
    val phase = actorState.get(actor)
    match phase {
      | ReadLatest(observedLatest) => {
        val targetV = observedLatest + 1
        val entry = { version: targetV, nonce: nextUploadNonce, contentHash: contentHash }
        all {
          nextUploadNonce < 14,
          storageEntries' = storageEntries.union(Set(entry)),
          actorState' = actorState.put(actor, UploadedBlob(entry)),
          nextUploadNonce' = nextUploadNonce + 1,
          latestVersion' = latestVersion,
          committedHistory' = committedHistory,
          committedEntries' = committedEntries
        }
      }
      | _ => all { false, unchangedAll }
    }
  }

  // Step 3a: Atomic DB Transaction Commit (UNIQUE(artifact_id, version_number) + latest_version check)
  action commitPublish(actor: ActorId): bool = {
    val phase = actorState.get(actor)
    match phase {
      | UploadedBlob(entry) => {
        if (entry.version == latestVersion + 1 and not(committedEntries.keys().contains(entry.version))) all {
          latestVersion' = entry.version,
          committedEntries' = committedEntries.put(entry.version, entry),
          committedHistory' = committedHistory.put(entry.version, entry.contentHash),
          actorState' = actorState.put(actor, Idle),
          nextUploadNonce' = nextUploadNonce,
          storageEntries' = storageEntries
        } else all {
          // Concurrent publish conflict (UNIQUE constraint violation) -> abort & retry from Idle
          latestVersion' = latestVersion,
          committedEntries' = committedEntries,
          committedHistory' = committedHistory,
          actorState' = actorState.put(actor, Idle),
          nextUploadNonce' = nextUploadNonce,
          storageEntries' = storageEntries
        }
      }
      | _ => all { false, unchangedAll }
    }
  }

  // Step 3b: Crash mid-flight before DB commit (leaves uncommitted blobs as safe orphans)
  action crashBeforeCommit(actor: ActorId): bool = all {
    actorState.get(actor) != Idle,
    actorState' = actorState.put(actor, Idle),
    latestVersion' = latestVersion,
    committedHistory' = committedHistory,
    nextUploadNonce' = nextUploadNonce,
    storageEntries' = storageEntries,
    committedEntries' = committedEntries
  }

  // Step 4: Orphan GC deletes storage entries not referenced by any committed version and not in-flight
  action gcOrphanBlob: bool = {
    val committedSet = committedEntries.keys().map(v => committedEntries.get(v))
    val activeTargets = ACTORS.filter(a => match actorState.get(a) {
      | UploadedBlob(_) => true
      | _ => false
    })
    val orphans = storageEntries.exclude(committedSet)
    all {
      activeTargets.size() == 0,
      orphans.size() > 0,
      nondet o = oneOf(orphans)
      all {
        storageEntries' = storageEntries.exclude(Set(o)),
        latestVersion' = latestVersion,
        actorState' = actorState,
        committedHistory' = committedHistory,
        nextUploadNonce' = nextUploadNonce,
        committedEntries' = committedEntries
      }
    }
  }

  action step = any {
    { nondet a = oneOf(ACTORS); startPublish(a) },
    { nondet a = oneOf(ACTORS); nondet h = oneOf(HASHES); uploadBlobs(a, h) },
    { nondet a = oneOf(ACTORS); commitPublish(a) },
    { nondet a = oneOf(ACTORS); crashBeforeCommit(a) },
    gcOrphanBlob
  }

  // ==================== CONSISTENCY INVARIANTS ====================

  val noDanglingStorageRef: bool =
    committedEntries.keys().forall(v =>
      storageEntries.contains(committedEntries.get(v))
    )

  val strictVersionMonotonicity: bool =
    committedEntries.keys().size() == latestVersion and
    1.to(latestVersion).forall(v => committedEntries.keys().contains(v))

  val versionImmutability: bool =
    committedHistory.keys().forall(v =>
      committedEntries.keys().contains(v) and
      committedEntries.get(v).contentHash == committedHistory.get(v)
    )

  val allInvariants: bool =
    noDanglingStorageRef and
    strictVersionMonotonicity and
    versionImmutability

  // ==================== EXECUTABLE FORMAL TESTS ====================

  run concurrentRaceSafetyTest =
    init
      .then(startPublish("agentA"))
      .then(startPublish("agentB"))
      .then(uploadBlobs("agentA", "hash_alpha"))
      .then(uploadBlobs("agentB", "hash_beta"))
      .then(commitPublish("agentA"))
      .expect(latestVersion == 1 and committedEntries.get(1).contentHash == "hash_alpha")
      .then(commitPublish("agentB"))
      .expect(latestVersion == 1 and committedEntries.get(1).contentHash == "hash_alpha")
      .then(startPublish("agentB"))
      .then(uploadBlobs("agentB", "hash_beta"))
      .then(commitPublish("agentB"))
      .expect(latestVersion == 2 and committedEntries.get(2).contentHash == "hash_beta")
      .then(gcOrphanBlob)
      .expect(allInvariants)

  run crashBeforeCommitTest =
    init
      .then(startPublish("agentA"))
      .then(uploadBlobs("agentA", "hash_gamma"))
      .then(crashBeforeCommit("agentA"))
      .expect(latestVersion == 0)
      .then(gcOrphanBlob)
      .expect(storageEntries.size() == 0)
      .expect(allInvariants)
}
