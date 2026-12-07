import { provide } from "@agboss/core";
import { DATABASE_SETTINGS } from "@agboss/core/stores";
import { testUnit } from "@agboss/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StageModuleArtifactAction } from "../../src/actions/stage-module-artifact.action.js";
import { WorkerStallRepository } from "../../src/repositories/worker-stall.repository.js";
import { ReleaseLedgerService } from "../../src/services/release-ledger.service.js";

const candidate = {
  logicalTaskId: "rel:auth",
  releaseId: "rel",
  version: "1.0.0",
  attemptNumber: 2,
  moduleName: "auth",
  buildFlags: "",
  preparedByInstanceId: "w1",
  candidateDigest: "d",
  simulateWorkerStall: true,
};

describe("the stall drill under the effect guard (WorkerStallService in an idempotent step)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes its mark inside Idempotency.fenced, freezes after it, and the stage write still runs", async () => {
    vi.stubEnv("AGBOSS_BLOCK_WORKER_ON_STALL", "true");
    vi.stubEnv("AGBOSS_BLOCK_SECONDS", "0");
    const staged = vi.fn(() =>
      Promise.resolve({ artifactId: "a", artifactPath: "p", committedByInstanceId: "w1", fencingToken: 1, replayed: false }),
    );
    const run = testUnit(StageModuleArtifactAction, {
      services: [
        provide(DATABASE_SETTINGS, { kind: "sqlite", path: ":memory:" }),
        WorkerStallRepository,
        provide(ReleaseLedgerService, Object.assign(Object.create(ReleaseLedgerService.prototype) as ReleaseLedgerService, { stageModuleArtifact: staged })),
      ],
    });

    const { output } = await run({ preparedCandidate: candidate });

    expect(output).toMatchObject({ status: "STAGED", fencingToken: 1 });
    expect(staged).toHaveBeenCalledTimes(1);
  });
});
