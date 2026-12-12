import { Injectable } from "@agboss/core";
import { and, eq } from "drizzle-orm";
import { releaseCandidateLocksTable, type LedgerCandidateLockRow } from "../schemas/release-ledger.schema.js";
import { LedgerDatabaseRepository, type LedgerDb } from "./ledger-database.repository.js";

/** The ledger's candidate-lock rows, read: asked inside an effect (through its transaction) or outside any. */
@Injectable({ effect: "reads", deps: [LedgerDatabaseRepository] })
export class ReleaseCandidateQueryRepository {
  constructor(private readonly database: LedgerDatabaseRepository) {}

  async findById(
    candidateLockId: string,
    executor: LedgerDb = this.database.db(),
  ): Promise<LedgerCandidateLockRow | undefined> {
    const rows = await executor
      .select()
      .from(releaseCandidateLocksTable)
      .where(eq(releaseCandidateLocksTable.candidateLockId, candidateLockId))
      .limit(1);
    return rows[0];
  }

  async findByIdempotencyKey(
    idempotencyKey: string,
    executor: LedgerDb = this.database.db(),
  ): Promise<LedgerCandidateLockRow | undefined> {
    const rows = await executor
      .select()
      .from(releaseCandidateLocksTable)
      .where(eq(releaseCandidateLocksTable.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0];
  }

  async findFailureDiagnostic(
    releaseId: string,
    attemptNumber: number,
    executor: LedgerDb = this.database.db(),
  ): Promise<string | null> {
    const rows = await executor
      .select({ failureDiagnostic: releaseCandidateLocksTable.failureDiagnostic })
      .from(releaseCandidateLocksTable)
      .where(
        and(
          eq(releaseCandidateLocksTable.releaseId, releaseId),
          eq(releaseCandidateLocksTable.attemptNumber, attemptNumber),
        ),
      )
      .limit(1);
    return rows[0]?.failureDiagnostic ?? null;
  }
}
