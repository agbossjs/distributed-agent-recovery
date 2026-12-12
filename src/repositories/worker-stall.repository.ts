import { Injectable, Port } from "@agboss/core";
import { eq } from "drizzle-orm";
import { workerStallsTable, type WorkerStallRow } from "../schemas/release-ledger.schema.js";
import { LedgerDatabaseRepository, type LedgerDb } from "./ledger-database.repository.js";

/** Reads a drill mark: the stall service asks it from the step's own body. */
@Port({ effect: "reads" })
export abstract class WorkerStallLookupPort {
  abstract find(executionId: string): Promise<WorkerStallRow | undefined>;
}

/** Writes a drill mark: naturally idempotent (one row per execution), so it goes inside `Idempotency.fenced`. */
@Port({
  effect: "writes-idempotent",
  reason: "INSERT ... ON CONFLICT DO NOTHING keyed by the execution id: a repeat changes nothing",
})
export abstract class WorkerStallMarkPort {
  abstract insertIfAbsent(row: WorkerStallRow): Promise<void>;
}

/** The stall drill's marks: which worker froze (or died) inside which module task. */
@Injectable({
  effect: "writes-idempotent",
  reason: "the mark is one row per execution id, inserted with ON CONFLICT DO NOTHING",
  injectAs: [WorkerStallLookupPort, WorkerStallMarkPort],
  deps: [LedgerDatabaseRepository],
})
export class WorkerStallRepository implements WorkerStallLookupPort, WorkerStallMarkPort {
  constructor(private readonly database: LedgerDatabaseRepository) {}

  async find(executionId: string, executor: LedgerDb = this.database.db()): Promise<WorkerStallRow | undefined> {
    const rows = await executor
      .select()
      .from(workerStallsTable)
      .where(eq(workerStallsTable.executionId, executionId))
      .limit(1);
    return rows[0];
  }

  async insertIfAbsent(row: WorkerStallRow, executor: LedgerDb = this.database.db()): Promise<void> {
    await executor.insert(workerStallsTable).values(row).onConflictDoNothing();
  }
}
