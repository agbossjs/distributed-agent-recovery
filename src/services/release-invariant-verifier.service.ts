import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Injectable } from "@agboss/core";
import { LedgerSnapshotRepository } from "../repositories/ledger-snapshot.repository.js";
import type {
  LedgerArtifactRow,
  LedgerEventRow,
  LedgerSnapshot,
  WorkerStallRow,
} from "../schemas/release-ledger.schema.js";
import { StallMode } from "./worker-stall.service.js";

export interface InvariantCheckResult {
  readonly id: string;
  readonly number: number;
  readonly description: string;
  readonly status: "VERIFIED" | "FAILED";
  readonly evidence: Readonly<Record<string, unknown>>;
}

export interface InvariantVerificationReport {
  readonly releaseId: string;
  readonly sqlitePath: string;
  readonly artifactDir: string;
  readonly allVerified: boolean;
  readonly checks: readonly InvariantCheckResult[];
}

const DEFAULT_MODULES = ["auth-service", "payment-engine", "telemetry-collector"] as const;
const STAGE_EFFECT = "FENCED_EFFECT:stage-module-artifact";

/**
 * The eight invariants of a recovered release, read from the ledger's SQLite file alone: the
 * artifacts, the candidate locks, the stall drill's mark and the evidence timeline (the ledger's
 * own events and the lease events the `LeaseEvidenceObserver` copies from the framework's audit log).
 */
@Injectable()
export class ReleaseInvariantVerifierService {
  static async verifyFromFile(params: {
    readonly sqlitePath: string;
    readonly artifactDir: string;
    readonly releaseId?: string;
    readonly expectedModules?: readonly string[];
    /** False for a run without the stall drill: invariants 7 and 8 are about it and are left out. */
    readonly takeoverDrill?: boolean;
  }): Promise<InvariantVerificationReport> {
    const releaseId = params.releaseId ?? "rel-2026.10.0";
    const expected = [...(params.expectedModules ?? DEFAULT_MODULES)].sort();
    if (!existsSync(params.sqlitePath)) {
      throw new Error(`SQLite database not found at ${params.sqlitePath}`);
    }
    const snap = await LedgerSnapshotRepository.readFromFile({ ...params, releaseId });
    return ReleaseInvariantVerifierService.verifySnapshot(snap, releaseId, expected, params.takeoverDrill ?? true);
  }

  static verifySnapshot(
    snap: LedgerSnapshot,
    releaseId: string,
    expected: readonly string[],
    takeoverDrill = true,
  ): InvariantVerificationReport {
    const promoted = snap.artifacts.filter((a) => a.attemptNumber === 2 && a.status === "PROMOTED");
    const attempt1 = snap.artifacts.filter((a) => a.attemptNumber === 1);
    const checks: InvariantCheckResult[] = [
      checkModulesCompleted(promoted, expected),
      checkFinalArtifactsExist(snap, promoted, expected),
      checkNoFailedAttemptActive(snap.artifactDir, releaseId, attempt1, expected),
      checkSagaCompensations(snap, attempt1, expected),
      checkNoDuplicateCommits(snap.artifacts, promoted, expected),
      checkMultiInstanceParticipation(snap.artifacts),
      ...(takeoverDrill ? checkZombieFencingAndTakeover(snap, promoted) : []),
    ];
    return {
      releaseId,
      sqlitePath: snap.sqlitePath,
      artifactDir: snap.artifactDir,
      allVerified: checks.every((c) => c.status === "VERIFIED"),
      checks,
    };
  }
}

function check(
  number: number, id: string, description: string, ok: boolean, evidence: Readonly<Record<string, unknown>>,
): InvariantCheckResult {
  return { id, number, description, status: ok ? "VERIFIED" : "FAILED", evidence };
}

function checkModulesCompleted(promoted: readonly LedgerArtifactRow[], expected: readonly string[]): InvariantCheckResult {
  const names = promoted.map((a) => a.moduleName).sort();
  const ok = names.length === expected.length && names.every((m, i) => m === expected[i]);
  return check(1, "INV-1-ALL-MODULES-COMPLETED", "Every expected module was completed", ok, { expected, promoted: names });
}

function checkFinalArtifactsExist(
  snap: LedgerSnapshot, promoted: readonly LedgerArtifactRow[], expected: readonly string[],
): InvariantCheckResult {
  const manifestPath = snap.candidateLocks.find((l) => l.attemptNumber === 2)?.manifestPath ?? null;
  const manifestExists = manifestPath !== null && existsSync(manifestPath);
  const manifestCount =
    manifestExists && manifestPath !== null
      ? ((JSON.parse(readFileSync(manifestPath, "utf8")) as { modules?: unknown[] }).modules?.length ?? 0)
      : 0;
  const filesExist = promoted.length === expected.length && promoted.every((a) => existsSync(a.artifactPath));
  return check(2, "INV-2-FINAL-ARTIFACTS-EXIST", "Required final artifacts exist", manifestExists && manifestCount === expected.length && filesExist, {
    releaseManifestPath: manifestPath, manifestCount,
  });
}

function checkNoFailedAttemptActive(
  artifactDir: string, releaseId: string, attempt1: readonly LedgerArtifactRow[], expected: readonly string[],
): InvariantCheckResult {
  const activeDb = attempt1.filter((a) => a.status === "STAGED" || a.status === "PROMOTED");
  const stagingDir = resolve(artifactDir, "staging", releaseId, "attempt-1");
  const remainingFiles = expected.filter((m) => existsSync(resolve(stagingDir, `${m}.artifact.json`)));
  const ok = attempt1.length === expected.length && activeDb.length === 0 && remainingFiles.length === 0;
  return check(3, "INV-3-NO-FAILED-ATTEMPT-ARTIFACTS-ACTIVE", "No artifacts from the failed attempt remain active", ok, {
    attempt1Recorded: attempt1.length, activeInDb: activeDb.length, remainingFiles,
  });
}

function checkSagaCompensations(
  snap: LedgerSnapshot, attempt1: readonly LedgerArtifactRow[], expected: readonly string[],
): InvariantCheckResult {
  const lock1 = snap.candidateLocks.find((l) => l.attemptNumber === 1);
  const compArts = attempt1.filter((a) => a.status === "COMPENSATED" && a.compensatedByKey !== null);
  const compEvents = snap.events.filter((e) => e.attemptNumber === 1 && e.outcome === "COMPENSATED");
  const ok = lock1?.status === "COMPENSATED" && compArts.length === expected.length && compEvents.length === expected.length + 1;
  return check(4, "INV-4-SAGA-COMPENSATIONS-RECORDED-AND-APPLIED", "Compensations were actually recorded and applied", ok, {
    lockStatus: lock1?.status ?? "MISSING", compensatedArtifacts: compArts.length, compensationEvents: compEvents.length,
  });
}

function checkNoDuplicateCommits(
  all: readonly LedgerArtifactRow[], promoted: readonly LedgerArtifactRow[], expected: readonly string[],
): InvariantCheckResult {
  const activeCounts = new Map<string, number>();
  for (const a of all) {
    if (a.status === "STAGED" || a.status === "PROMOTED") {
      const k = `a${String(a.attemptNumber)}:${a.logicalTaskId}`;
      activeCounts.set(k, (activeCounts.get(k) ?? 0) + 1);
    }
  }
  const dupes = [...activeCounts.entries()].filter(([, cnt]) => cnt > 1);
  const uniqueKeys = new Set(all.map((a) => a.idempotencyKey));
  const ok = dupes.length === 0 && uniqueKeys.size === all.length && promoted.length === expected.length;
  return check(5, "INV-5-NO-DUPLICATE-EXTERNAL-COMMITS", "No duplicate externally committed logical operation exists", ok, {
    totalRows: all.length, uniqueIdempotencyKeys: uniqueKeys.size, duplicates: dupes,
  });
}

function checkMultiInstanceParticipation(all: readonly LedgerArtifactRow[]): InvariantCheckResult {
  const instances = [...new Set(all.flatMap((a) => [a.preparedByInstanceId, a.committedByInstanceId]))];
  return check(6, "INV-6-MULTI-INSTANCE-PARTICIPATION", "At least two distinct instances participated in distributed execution", instances.length >= 2, {
    distinctWorkerCount: instances.length, workerInstanceIds: instances,
  });
}

/** What the evidence timeline says about the stalled execution's leases and its stage write. */
interface StallEvidence {
  /** Another instance took the stalled worker's lease over (the reclaim of the child). */
  readonly takeover: LedgerEventRow | undefined;
  /** The fencing token the stalled worker held when it froze (or died): the stale one. */
  readonly stalledToken: number | null;
  readonly refusedAtWrite: LedgerEventRow | undefined;
  readonly handedOver: LedgerEventRow | undefined;
  /** Every stage write of the execution that ran (committed), by whoever held its lease then. */
  readonly stageWrites: readonly LedgerEventRow[];
  /** The ledger's own record of the staged artifact, written in the effect's transaction: once per commit. */
  readonly stagedRecords: number;
}

/** The token the takeover moved the lease from (the observer's copy of the audit event). */
function previousTokenOf(takeover: LedgerEventRow | undefined): number | null {
  if (takeover === undefined) return null;
  const details = JSON.parse(takeover.details) as { previousToken?: unknown };
  return typeof details.previousToken === "number" ? details.previousToken : null;
}

function evidenceOf(snap: LedgerSnapshot, stall: WorkerStallRow): StallEvidence {
  const own = snap.events.filter((e) => e.executionId === stall.executionId);
  const byStalled = own.filter((e) => e.instanceId === stall.stalledInstanceId);
  const takeover = own.find((e) => e.operation === "LEASE_TAKEOVER" && e.instanceId !== stall.stalledInstanceId);
  const refusedAtWrite = byStalled.find((e) => e.operation === STAGE_EFFECT && e.outcome === "refused");
  return {
    takeover,
    stalledToken: previousTokenOf(takeover) ?? refusedAtWrite?.fencingToken ?? null,
    refusedAtWrite,
    handedOver: byStalled.find((e) => e.operation === "STEP_HANDED_OVER"),
    stageWrites: own.filter((e) => e.operation === STAGE_EFFECT && e.outcome === "ran"),
    stagedRecords: own.filter((e) => e.operation === "STAGE_ARTIFACT" && e.outcome === "APPLIED").length,
  };
}

/**
 * Invariants 7 and 8 are about fencing tokens, not about which process wrote: the stale write is one
 * made under the token the stalled worker held, and the replacement is whoever holds a newer one. A
 * block-thread zombie that wakes, is refused at its write and then claims the requeued child afresh
 * (another worker had not claimed it yet: on SQLite a worker of another process claims at its sweep)
 * writes under a new token of its own claim — a legitimate replacement, not a stale write.
 */
function checkZombieFencingAndTakeover(
  snap: LedgerSnapshot, promoted: readonly LedgerArtifactRow[],
): readonly [InvariantCheckResult, InvariantCheckResult] {
  const stall = snap.stalls.find((s) => s.attemptNumber === 2);
  const evidence = stall === undefined ? undefined : evidenceOf(snap, stall);
  const hardCrash = stall?.mode === StallMode.CrashProcess;
  const rec = promoted.find((a) => a.logicalTaskId === stall?.logicalTaskId);
  const stalledToken = evidence?.stalledToken ?? null;
  const takeoverToken = evidence?.takeover?.fencingToken ?? null;
  const writes = evidence?.stageWrites ?? [];
  // the observer is at-least-once: a repeated copy of one write is the same (instance, token)
  const distinctWrites = [...new Map(writes.map((w) => [`${w.instanceId}@${String(w.fencingToken)}`, w])).values()];
  const replacementWrite = distinctWrites.length === 1 ? distinctWrites[0] : undefined;
  const replacementToken = replacementWrite?.fencingToken ?? null;
  const isNewer = (token: number | null): boolean => token !== null && stalledToken !== null && token > stalledToken;

  // a zombie that woke is refused at its protected write (layer 1: the fenced effect) or stopped by the
  // lease's own fence before it got there (layer 2: the hand-over); one that died never writes at all
  const zombieFenced = hardCrash
    ? evidence?.refusedAtWrite === undefined && evidence?.handedOver === undefined
    : evidence?.refusedAtWrite !== undefined || evidence?.handedOver !== undefined;
  const staleWriteCommitted = stall !== undefined && writes.some((w) => !isNewer(w.fencingToken));
  const committedOnce = replacementWrite !== undefined && evidence?.stagedRecords === 1;
  const inv7Ok = stall !== undefined && evidence?.takeover !== undefined && isNewer(takeoverToken) &&
    zombieFenced && !staleWriteCommitted;
  const inv8Ok = stall !== undefined && rec !== undefined && evidence?.takeover !== undefined &&
    rec.executionId === stall.executionId && rec.preparedByInstanceId === stall.stalledInstanceId &&
    committedOnce && replacementWrite !== undefined && rec.committedByInstanceId === replacementWrite.instanceId &&
    isNewer(replacementToken) && (replacementToken ?? 0) >= (takeoverToken ?? Number.POSITIVE_INFINITY);

  return [
    check(7, "INV-7-ZOMBIE-WORKER-FENCED", "Zombie worker fenced: its lease was taken over at a higher fencing token and no write under its stale token committed", inv7Ok, {
      stallMode: stall?.mode ?? null,
      stalledInstanceId: stall?.stalledInstanceId ?? null,
      executionId: stall?.executionId ?? null,
      stalledFencingToken: stalledToken,
      takeoverFencingToken: takeoverToken,
      takeoverInstanceId: evidence?.takeover?.instanceId ?? null,
      layer1RefusedAtFencedWrite: evidence?.refusedAtWrite !== undefined,
      layer1ObservedToken: evidence?.refusedAtWrite === undefined ? null : evidence.refusedAtWrite.details,
      layer2StepHandedOver: evidence?.handedOver?.outcome ?? null,
      staleWriteCommitted,
    }),
    check(8, "INV-8-ORIGINAL-LOGICAL-TASK-COMPLETED-AFTER-TAKEOVER", "Original child execution resumed from its checkpoint under a newer fencing token and committed once", inv8Ok, {
      logicalTaskId: stall?.logicalTaskId ?? null,
      preservedExecutionId: rec?.executionId ?? null,
      preparedBy: rec?.preparedByInstanceId ?? null,
      takenOverBy: rec?.committedByInstanceId ?? null,
      replacementFencingToken: replacementToken,
      stageWritesCommitted: distinctWrites.length,
      stagedRecords: evidence?.stagedRecords ?? 0,
      replacementWriterMatchesCommitter: replacementWrite?.instanceId === rec?.committedByInstanceId,
      // informational: a woken block-thread zombie may claim the requeued child afresh before another worker's sweep
      replacementIsStalledProcess: rec !== undefined && rec.committedByInstanceId === stall?.stalledInstanceId,
    }),
  ];
}
