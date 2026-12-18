import type { OwnerScope } from "../owner/ownerScope.js";

export type TableFields = Record<string, string | number | boolean>;
export type TableColumns = Record<string, "string" | "number" | "boolean">;
/** On a named table, limit 0 returns the columns with empty rows and no cursor. */
export type TableRead = { table?: string; where?: TableFields; after?: string; limit?: number };
export type TableWrite = {
  table: string;
  columns?: TableColumns;
  rows?: Array<{ key: string; set: TableFields; on_insert?: TableFields }>;
};
export type TableResult =
  | { tables: string[]; next_key?: string }
  | { table: string; columns: TableColumns; rows: Array<{ key: string; values: TableFields }>; next_key?: string };

export class TableError extends Error {}
export class TableNotFoundError extends TableError {}

export interface TableStore {
  read(owner: OwnerScope, root: string, input: TableRead): Promise<TableResult>;
  write(owner: OwnerScope, root: string, input: TableWrite): Promise<{ inserted: number; updated: number }>;
}
