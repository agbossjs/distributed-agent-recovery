import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteConnection } from "@agboss/core/stores";
import { afterEach, describe, expect, it } from "vitest";
import { LedgerDatabaseRepository } from "../../src/repositories/ledger-database.repository.js";
import { LedgerEventRepository } from "../../src/repositories/ledger-event.repository.js";
import { WorkerStallRepository } from "../../src/repositories/worker-stall.repository.js";

const event = {
  executionId: "exec-1",
  instanceId: "worker-a",
  fencingToken: 1,
  operation: "LEASE_TAKEOVER",
  outcome: "remote-child",
  details: "{}",
  recordedAt: 1,
};

const dirs: string[] = [];

function ledgerOnFile(): { readonly path: string; readonly connection: SqliteConnection; readonly database: LedgerDatabaseRepository } {
  const dir = mkdtempSync(join(tmpdir(), "dar-ledger-"));
  dirs.push(dir);
  const path = join(dir, "cluster-state.sqlite");
  const connection = new SqliteConnection({ kind: "sqlite", path } as never);
  return { path, connection, database: new LedgerDatabaseRepository(connection) };
}

/** Resolves after `ms` of real time: the hold or the lock under test is released by then. */
const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the ledger's statements outside an effect (db()) on the shared SQLite file", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("wait behind an open runOnce hold of this process instead of failing on the file's mutex", async () => {
    const { connection, database } = ledgerOnFile();
    const events = new LedgerEventRepository(database);
    const stalls = new WorkerStallRepository(database);
    let release = (): void => undefined;
    const holding = connection.held(() => new Promise<void>((resolve) => (release = resolve)));
    await after(10);

    const insert = events.insert(event);
    const read = stalls.find("exec-1");
    await after(50);
    release();

    await expect(insert).resolves.toBeUndefined();
    await expect(read).resolves.toBeUndefined();
    await holding;
  });

  it("wait for another process's write lock instead of failing at once with SQLITE_BUSY", async () => {
    const { path, database } = ledgerOnFile();
    const events = new LedgerEventRepository(database);
    const other = new DatabaseSync(path);
    other.exec("BEGIN IMMEDIATE");

    const insert = events.insert(event);
    await after(50);
    other.exec("ROLLBACK");
    other.close();

    await expect(insert).resolves.toBeUndefined();
    const rows = await LedgerDatabaseRepository.withSqliteFile(path, (db) => db.all<{ n: number }>("SELECT count(*) AS n FROM ledger_events"));
    expect(rows).toEqual([[1]]);
  });
});
