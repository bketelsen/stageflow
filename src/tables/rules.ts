import { TableError, TableNotFoundError, type TableColumns, type TableFields, type TableRead, type TableResult, type TableWrite } from "./storePort.js";

export function isTableDatabase(name: string): boolean {
  return /^tables\/[a-f0-9]{64}\.db$/.test(name);
}

export const TABLE_PAGE_SIZE = 200;
const MAX_ROW_BYTES = 32 * 1024;

function checkName(name: string) {
  if (!name || Buffer.byteLength(name) > 512) throw new TableError("Use a name or key of 1–512 UTF-8 bytes.");
}

function checkFields(columns: TableColumns, values: TableFields) {
  for (const [name, value] of Object.entries(values)) {
    if (!Object.hasOwn(columns, name)) throw new TableError(`Unknown column "${name}".`);
    if (typeof value !== columns[name]) throw new TableError(`Column "${name}" expects ${columns[name]}.`);
  }
}

export function pageSize({ table, after, limit = 50 }: TableRead): number {
  if (table !== undefined) checkName(table);
  if (after) checkName(after);
  const minimum = table === undefined ? 1 : 0;
  if (!Number.isInteger(limit) || limit < minimum || limit > TABLE_PAGE_SIZE) {
    throw new TableError(`Use a limit from ${minimum} to ${TABLE_PAGE_SIZE}.`);
  }
  return limit;
}

export function tableNames(names: string[], limit: number): TableResult {
  return names.length > limit ? { tables: names.slice(0, limit), next_key: names[limit - 1] } : { tables: names };
}

export function readColumns(table: string, columns: TableColumns | undefined, where: TableFields = {}): TableColumns {
  if (!columns) throw new TableNotFoundError(`Unknown table "${table}". Omit table to list names, or supply columns on the first write to create it.`);
  if (Buffer.byteLength(JSON.stringify(where)) > MAX_ROW_BYTES) throw new TableError("Filter exceeds 32 KiB.");
  checkFields(columns, where);
  return columns;
}

export function readRows(
  table: string, columns: TableColumns, limit: number,
  candidates: Iterable<{ key: string; values?: TableFields }>,
): TableResult {
  const rows: Array<{ key: string; values: TableFields }> = [];
  let scanned = 0;
  let last: string | undefined;
  for (const { key, values } of candidates) {
    if (scanned === TABLE_PAGE_SIZE || rows.length === limit) {
      return { table, columns, rows, next_key: last };
    }
    if (values) rows.push({ key, values });
    last = key;
    scanned++;
  }
  return { table, columns, rows };
}

export function prepareWrite(
  { table, columns = {}, rows = [] }: TableWrite,
  previous: TableColumns = {},
  load: (key: string) => TableFields | undefined,
) {
  checkName(table);
  if (!Object.keys(columns).length && !rows.length) throw new TableError("Supply columns or rows.");
  if (rows.length > TABLE_PAGE_SIZE || Buffer.byteLength(JSON.stringify({ columns, rows })) > 1024 * 1024) {
    throw new TableError("Split the write into batches of at most 200 rows and 1 MiB.");
  }
  const schema = { ...previous, ...columns };
  if (Object.keys(schema).length > 128) throw new TableError("A table can have up to 128 columns.");
  for (const [name, type] of Object.entries(columns)) {
    checkName(name);
    if (Object.hasOwn(previous, name) && previous[name] !== type) {
      throw new TableError(`Column "${name}" already has type ${previous[name]}.`);
    }
  }
  const updates = new Map<string, TableFields>();
  let inserted = 0;
  for (const row of rows) {
    checkName(row.key);
    checkFields(schema, row.set);
    checkFields(schema, row.on_insert ?? {});
    const stored = updates.get(row.key) ?? load(row.key);
    if (!stored) inserted++;
    const values = { ...(stored ?? row.on_insert), ...row.set };
    if (Buffer.byteLength(JSON.stringify(values)) > MAX_ROW_BYTES) {
      throw new TableError(`Row "${row.key}" exceeds 32 KiB. Store large content in an artifact.`);
    }
    updates.set(row.key, values);
  }
  return { schema, updates, counts: { inserted, updated: rows.length - inserted } };
}
