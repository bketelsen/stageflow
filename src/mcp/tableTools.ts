import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defaultAgentProjectRoot } from "../agents/projectRoot.js";
import { CatalogPathError, catalogPathErrorBody, resolveCatalogStartInput, resolveWritableCatalogRoot } from "../config/catalogRelativePath.js";
import { getRequestOwner } from "../owner/context.js";
import { TABLE_PAGE_SIZE } from "../tables/rules.js";
import { TableError, type TableStore } from "../tables/storePort.js";
import type { McpToolDeps } from "./deps.js";
import { textResult } from "./toolResults.js";

const name = z.string().min(1);
const fields = z.record(name, z.union([z.string(), z.number(), z.boolean()]));
const readSchema = z.object({
  project_root: z.string().optional(),
  table: z.string().optional(),
  where: fields.optional(),
  after: z.string().optional(),
  limit: z.number().int().min(0).max(TABLE_PAGE_SIZE).optional(),
});
const writeSchema = z.object({
  project_root: z.string().optional(),
  table: name,
  columns: z.record(name, z.enum(["string", "number", "boolean"])).optional(),
  rows: z.array(z.object({ key: name, set: fields, on_insert: fields.optional() })).max(TABLE_PAGE_SIZE).optional(),
});

export function registerTableTools(server: McpServer, deps: McpToolDeps): void {
  async function call(project: string | undefined, write: boolean, work: (store: TableStore, root: string) => Promise<unknown>) {
    if (!deps.tables) return textResult({ code: "tables.unavailable" }, true);
    try {
      const resolve = write ? resolveWritableCatalogRoot : resolveCatalogStartInput;
      const defaultRoot = defaultAgentProjectRoot(deps.cwd);
      const root = project === undefined || project === defaultRoot
        ? defaultRoot
        : (await resolve({ store: deps.store, bootCwd: deps.cwd }, project)).wireRoot.path;
      return textResult(await work(deps.tables, root));
    } catch (error) {
      if (error instanceof CatalogPathError) return textResult(catalogPathErrorBody(error), true);
      if (error instanceof TableError) return textResult({ code: "tables.invalid", message: error.message }, true);
      return textResult({ code: "tables.unavailable" }, true);
    }
  }

  server.registerTool("read_table", {
    description: "Omit table to list names. Read a table for columns, keyed rows and UTC read_at. Set limit to 0 on a named table for columns only. Match all where fields exactly. Pass next_key as after even on an empty filtered page.",
    inputSchema: readSchema,
  }, ({ project_root, table, ...input }) => call(project_root, false, async (store, root) => ({
    ...await store.read(getRequestOwner(), root, { ...input, table: table || undefined }),
    read_at: new Date().toISOString(),
  })));

  server.registerTool("write_table", {
    description: "Create or extend a table with columns (name to type) and/or upsert up to 200 rows by stable key. set patches supplied fields only. on_insert sets defaults for new rows only.",
    inputSchema: writeSchema,
  }, ({ project_root, ...input }) => call(project_root, true, (store, root) => store.write(getRequestOwner(), root, input)));
}
