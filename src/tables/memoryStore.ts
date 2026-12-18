import type { OwnerScope } from "../owner/ownerScope.js";
import { TABLE_PAGE_SIZE, pageSize, prepareWrite, readColumns, readRows, tableNames } from "./rules.js";
import type { TableColumns, TableFields, TableRead, TableResult, TableStore, TableWrite } from "./storePort.js";

// Keep the same UTF-8 ordering as SQLite and seek directly to each page.
class OrderedMap<T> {
  private readonly keys: string[] = [];
  private readonly values = new Map<string, T>();

  private upperBound(key: string) {
    const bytes = Buffer.from(key);
    let low = 0;
    let high = this.keys.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (Buffer.from(this.keys[mid]!).compare(bytes) <= 0) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  page(after: string, limit: number) {
    const start = this.upperBound(after);
    return this.keys.slice(start, start + limit + 1);
  }

  get(key: string) {
    return this.values.get(key);
  }

  set(key: string, value: T) {
    if (!this.values.has(key)) this.keys.splice(this.upperBound(key), 0, key);
    this.values.set(key, value);
  }
}

type Table = { columns: TableColumns; rows: OrderedMap<TableFields> };

export class MemoryTableStore implements TableStore {
  private readonly projects = new Map<string, OrderedMap<Table>>();

  async read(owner: OwnerScope, root: string, input: TableRead): Promise<TableResult> {
    const tables = this.projects.get(JSON.stringify([owner.id, root]));
    const limit = pageSize(input);
    const { table, where, after = "" } = input;
    if (table === undefined) return tableNames(tables?.page(after, limit) ?? [], limit);
    const saved = tables?.get(table);
    const columns = readColumns(table, saved?.columns, where);
    if (limit === 0) return { table, columns: { ...columns }, rows: [] };
    const filters = Object.entries(where ?? {});
    const candidates = saved!.rows.page(after, TABLE_PAGE_SIZE).map((key) => {
      const values = saved!.rows.get(key)!;
      return filters.every(([name, value]) => values[name] === value) ? { key, values } : { key };
    });
    return structuredClone(readRows(table, columns, limit, candidates));
  }

  async write(owner: OwnerScope, root: string, input: TableWrite) {
    const scope = JSON.stringify([owner.id, root]);
    const tables = this.projects.get(scope) ?? new OrderedMap<Table>();
    const saved = tables.get(input.table);
    const rows = saved?.rows ?? new OrderedMap<TableFields>();
    const { schema, updates, counts } = prepareWrite(input, saved?.columns, (key) => rows.get(key));
    for (const [key, values] of updates) rows.set(key, values);
    tables.set(input.table, { columns: schema, rows });
    this.projects.set(scope, tables);
    return counts;
  }
}
