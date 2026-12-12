import { Injectable } from "@agboss/core";
import { eq } from "drizzle-orm";
import {
  releaseCandidateLocksTable,
  type NewLedgerCandidateLockRow,
} from "../schemas/release-ledger.schema.js";
import {
  LedgerDatabaseRepository,
  type LedgerDb,
} from "./ledger-database.repository.js";

@Injectable({ effect: "writes-db", deps: [LedgerDatabaseRepository] })
export class ReleaseCandidateRepository {
  constructor(private readonly database: LedgerDatabaseRepository) {}

  async insert(
    row: NewLedgerCandidateLockRow,
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor.insert(releaseCandidateLocksTable).values(row);
  }

  async updateFailureDiagnostic(
    params: {
      readonly candidateLockId: string;
      readonly diagnostic: string;
      readonly updatedAt: number;
    },
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor
      .update(releaseCandidateLocksTable)
      .set({
        failureDiagnostic: params.diagnostic,
        updatedAt: params.updatedAt,
      })
      .where(eq(releaseCandidateLocksTable.candidateLockId, params.candidateLockId));
  }

  async markCompensated(
    params: {
      readonly candidateLockId: string;
      readonly compensatedByKey: string;
      readonly updatedAt: number;
    },
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor
      .update(releaseCandidateLocksTable)
      .set({
        status: "COMPENSATED",
        compensatedByKey: params.compensatedByKey,
        updatedAt: params.updatedAt,
      })
      .where(eq(releaseCandidateLocksTable.candidateLockId, params.candidateLockId));
  }

  async markPromoted(
    params: {
      readonly candidateLockId: string;
      readonly manifestPath: string;
      readonly participatingInstances: string;
      readonly updatedAt: number;
    },
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor
      .update(releaseCandidateLocksTable)
      .set({
        status: "PROMOTED",
        manifestPath: params.manifestPath,
        participatingInstances: params.participatingInstances,
        updatedAt: params.updatedAt,
      })
      .where(eq(releaseCandidateLocksTable.candidateLockId, params.candidateLockId));
  }
}
