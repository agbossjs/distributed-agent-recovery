import { describe, expect, it } from "vitest";
import type { LedgerArtifactRow, LedgerEventRow, LedgerSnapshot } from "../../src/schemas/release-ledger.schema.js";
import { ReleaseInvariantVerifierService } from "../../src/services/release-invariant-verifier.service.js";
import { StallMode } from "../../src/services/worker-stall.service.js";

const EXEC = "child-payment";
const ZOMBIE = "worker-a";
const OTHER = "worker-b";
const COORDINATOR = "coordinator";
const STAGE = "FENCED_EFFECT:stage-module-artifact";

let nextId = 1;
function event(instanceId: string, fencingToken: number | null, operation: string, outcome: string, details: object = {}): LedgerEventRow {
  return {
    eventId: nextId++, releaseId: null, attemptNumber: null, executionId: EXEC, instanceId, fencingToken,
    operation, outcome, details: JSON.stringify(details), recordedAt: nextId,
  };
}

const takeover = event(COORDINATOR, 2, "LEASE_TAKEOVER", "remote-child", { previousHolderInstanceId: ZOMBIE, previousToken: 1 });
const refused = event(ZOMBIE, 1, STAGE, "refused", { observedToken: 2 });
const handedOver = event(ZOMBIE, 1, "STEP_HANDED_OVER", "fenced", { observedToken: 2 });
const staged = (instanceId: string): LedgerEventRow => event(instanceId, null, "STAGE_ARTIFACT", "APPLIED");
const ran = (instanceId: string, token: number): LedgerEventRow => event(instanceId, token, STAGE, "ran");

function promoted(committedByInstanceId: string): LedgerArtifactRow {
  return {
    artifactId: "art", releaseId: "rel", version: "1", attemptNumber: 2, logicalTaskId: "rel:payment-engine",
    moduleName: "payment-engine", executionId: EXEC, preparedByInstanceId: ZOMBIE, committedByInstanceId,
    idempotencyKey: "k", status: "PROMOTED", artifactPath: "/nowhere", candidateDigest: "d", compensatedByKey: null,
    createdAt: 1, updatedAt: 1,
  };
}

function snapshot(events: readonly LedgerEventRow[], committedBy: string, mode = StallMode.BlockThread): LedgerSnapshot {
  return {
    sqlitePath: ":memory:", artifactDir: "/nowhere", candidateLocks: [], preparations: [],
    artifacts: [promoted(committedBy)],
    stalls: [{
      executionId: EXEC, logicalTaskId: "rel:payment-engine", releaseId: "rel", attemptNumber: 2,
      stalledInstanceId: ZOMBIE, stalledPid: 1, mode, createdAt: 1,
    }],
    events,
  };
}

function inv7and8(snap: LedgerSnapshot): readonly [string, string] {
  const report = ReleaseInvariantVerifierService.verifySnapshot(snap, "rel", ["payment-engine"]);
  const status = (n: number): string => report.checks.find((c) => c.number === n)?.status ?? "MISSING";
  return [status(7), status(8)];
}

describe("INV-7 and INV-8: the stall drill is judged by fencing tokens", () => {
  it("verifies a takeover finished by another worker under a newer token", () => {
    expect(inv7and8(snapshot([takeover, ran(OTHER, 3), staged(OTHER), refused, handedOver], OTHER))).toEqual(["VERIFIED", "VERIFIED"]);
  });

  it("verifies a woken zombie that was refused at its stale write and then claimed the requeued child afresh", () => {
    // the S4 run: the reclaim took the lease at 2, the zombie woke before another worker's sweep, was
    // refused at token 1 (observed 2) and committed once under token 3 of its own new claim
    expect(inv7and8(snapshot([takeover, refused, handedOver, ran(ZOMBIE, 3), staged(ZOMBIE)], ZOMBIE))).toEqual(["VERIFIED", "VERIFIED"]);
  });

  it("verifies a crashed worker's child finished by a replacement (the dead worker writes nothing)", () => {
    expect(inv7and8(snapshot([takeover, ran(OTHER, 3), staged(OTHER)], OTHER, StallMode.CrashProcess))).toEqual(["VERIFIED", "VERIFIED"]);
  });

  it("fails both when a write under the stale token committed", () => {
    expect(inv7and8(snapshot([takeover, ran(ZOMBIE, 1), staged(ZOMBIE)], ZOMBIE))).toEqual(["FAILED", "FAILED"]);
  });

  it("fails INV-8 when the stage write committed twice", () => {
    expect(inv7and8(snapshot([takeover, refused, ran(OTHER, 3), staged(OTHER), ran(ZOMBIE, 4), staged(ZOMBIE)], OTHER))[1]).toBe("FAILED");
  });

  it("fails INV-7 when the zombie woke and was never fenced", () => {
    expect(inv7and8(snapshot([takeover, ran(OTHER, 3), staged(OTHER)], OTHER))[0]).toBe("FAILED");
  });

  it("fails both when no other instance took the lease over", () => {
    expect(inv7and8(snapshot([refused, ran(ZOMBIE, 3), staged(ZOMBIE)], ZOMBIE))).toEqual(["FAILED", "FAILED"]);
  });

  it("fails INV-8 when the committer is not the instance whose write ran", () => {
    expect(inv7and8(snapshot([takeover, refused, ran(OTHER, 3), staged(OTHER)], ZOMBIE))[1]).toBe("FAILED");
  });

  it("reads a repeated observer copy of one write as one write", () => {
    expect(inv7and8(snapshot([takeover, refused, ran(OTHER, 3), ran(OTHER, 3), staged(OTHER)], OTHER))).toEqual(["VERIFIED", "VERIFIED"]);
  });
});
