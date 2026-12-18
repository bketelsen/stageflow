import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import type { OwnerScope } from "../owner/ownerScope.js";
import { pageSize, prepareWrite, readColumns, readRows, tableNames, TABLE_PAGE_SIZE } from "./rules.js";
import { TableError, type TableColumns, type TableFields, type TableRead, type TableResult, type TableStore, type TableWrite } from "./storePort.js";

function columnsFor(db: Database.Database, table: string): TableColumns | undefined {
  const row = db.prepare("SELECT columns_json FROM tables WHERE name = ?").pluck().get(table);
  return typeof row === "string" ? JSON.parse(row) : undefined;
}

function readPage(db: Database.Database, input: TableRead, limit: number): TableResult {
  const { table, after = "", where = {} } = input;
  if (table === undefined) {
    const names = db.prepare("SELECT name FROM tables WHERE name > ? ORDER BY name LIMIT ?")
      .pluck().all(after, limit + 1) as string[];
    return tableNames(names, limit);
  }
  const columns = readColumns(table, columnsFor(db, table), where);
  if (limit === 0) return { table, columns, rows: [] };
  // Limit candidates before discarding misses. A WHERE filter with LIMIT alone can scan the entire table.
  const query = db.prepare<[string, string, string, number], { key: string; data: string | null }>(`
    SELECT key, CASE WHEN NOT EXISTS (
      SELECT key, atom FROM json_each(?)
      EXCEPT SELECT key, atom FROM json_each(records.data)
    ) THEN data END AS data
    FROM records WHERE name = ? AND key > ? ORDER BY key LIMIT ?
  `);
  const records = query.iterate(JSON.stringify(where), table, after, TABLE_PAGE_SIZE + 1);
  function* candidates() {
    for (const { key, data } of records) {
      yield data === null ? { key } : { key, values: JSON.parse(data) as TableFields };
    }
  }
  return readRows(table, columns, limit, candidates());
}

function initialize(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tables (name TEXT PRIMARY KEY, columns_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (name TEXT, key TEXT, data TEXT NOT NULL, PRIMARY KEY (name, key));
  `);
}

function patch(db: Database.Database, input: TableWrite) {
  const { table } = input;
  const find = db.prepare("SELECT data FROM records WHERE name = ? AND key = ?").pluck();
  const { schema, updates, counts } = prepareWrite(input, columnsFor(db, table), (key) => {
    const stored = find.get(table, key);
    return typeof stored === "string" ? JSON.parse(stored) : undefined;
  });
  db.prepare("INSERT INTO tables VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET columns_json = excluded.columns_json")
    .run(table, JSON.stringify(schema));
  const save = db.prepare("INSERT INTO records VALUES (?, ?, ?) ON CONFLICT(name, key) DO UPDATE SET data = excluded.data");
  for (const [key, values] of updates) save.run(table, key, JSON.stringify(values));
  return counts;
}

// quick_check scans the whole snapshot. Keep that work off the Host event loop.
export function verifyTableDatabase(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../runstore/sqlite/verifyTable.mjs", import.meta.url), {
      workerData: file, execArgv: [],
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new TableError("Table database verification failed."));
    });
  });
}

export async function snapshotTableDatabase(source: string, dest: string): Promise<void> {
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(dest);
  } finally {
    db.close();
  }
  await verifyTableDatabase(dest);
}

export class SqliteTableStore implements TableStore {
  constructor(private readonly home: string) {}

  private file(owner: OwnerScope, root: string): string {
    let canonical: string;
    try {
      canonical = realpathSync(root);
    } catch {
      throw new TableError("Project directory is unavailable.");
    }
    const hash = createHash("sha256").update(JSON.stringify([owner.id, canonical])).digest("hex");
    return path.join(this.home, "tables", hash + ".db");
  }

  async read(owner: OwnerScope, root: string, input: TableRead): Promise<TableResult> {
    const file = this.file(owner, root);
    const limit = pageSize(input);
    if (!existsSync(file)) {
      if (input.table !== undefined) readColumns(input.table, undefined);
      return { tables: [] };
    }
    const db = new Database(file, { readonly: true, timeout: 50 });
    try {
      return db.transaction(() => readPage(db, input, limit))();
    } finally {
      db.close();
    }
  }

  async write(owner: OwnerScope, root: string, input: TableWrite) {
    const file = this.file(owner, root);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const db = new Database(file, { timeout: 50 });
    try {
      initialize(db);
      return db.transaction(() => patch(db, input)).immediate();
    } finally {
      db.close();
    }
  }
}
