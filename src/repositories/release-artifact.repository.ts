import { Injectable } from "@agboss/core";
import { eq } from "drizzle-orm";
import {
  releaseArtifactsTable,
  type NewLedgerArtifactRow,
} from "../schemas/release-ledger.schema.js";
import {
  LedgerDatabaseRepository,
  type LedgerDb,
} from "./ledger-database.repository.js";

@Injectable({ effect: "writes-db", deps: [LedgerDatabaseRepository] })
export class ReleaseArtifactRepository {
  constructor(private readonly database: LedgerDatabaseRepository) {}

  async insert(
    row: NewLedgerArtifactRow,
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor.insert(releaseArtifactsTable).values(row);
  }

  async markCompensated(
    params: {
      readonly artifactId: string;
      readonly compensatedByKey: string;
      readonly updatedAt: number;
    },
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor
      .update(releaseArtifactsTable)
      .set({
        status: "COMPENSATED",
        compensatedByKey: params.compensatedByKey,
        updatedAt: params.updatedAt,
      })
      .where(eq(releaseArtifactsTable.artifactId, params.artifactId));
  }

  async markPromoted(
    params: {
      readonly artifactId: string;
      readonly artifactPath: string;
      readonly updatedAt: number;
    },
    executor: LedgerDb = this.database.db(),
  ): Promise<void> {
    await executor
      .update(releaseArtifactsTable)
      .set({
        status: "PROMOTED",
        artifactPath: params.artifactPath,
        updatedAt: params.updatedAt,
      })
      .where(eq(releaseArtifactsTable.artifactId, params.artifactId));
  }
}
