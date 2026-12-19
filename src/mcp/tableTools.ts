import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defaultAgentProjectRoot } from "../agents/projectRoot.js";
import { CatalogPathError, catalogPathErrorBody, resolveCatalogStartInput, resolveWritableCatalogRoot } from "../config/catalogRelativePath.js";
import { sleepWithSignal } from "../effect/time.js";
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
  wait_while: z.object({ key: name, field: name, value: z.string() }).optional(),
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
    description: "Omit table to list. limit 0 for columns. Exact where. Page via after=next_key even if empty. wait_while pauses up to 25s on a matching row here.",
    inputSchema: readSchema,
  }, ({ project_root, table, wait_while, ...input }, ctx) => call(project_root, false, async (store, root) => {
    const owner = getRequestOwner();
    const deadline = Date.now() + 25_000;
    for (;;) {
      const page = await store.read(owner, root, { ...input, table: table || undefined });
      const remaining = deadline - Date.now();
      if (!wait_while || remaining <= 0 || !("rows" in page) ||
          !page.rows.some(row => row.key === wait_while.key && row.values[wait_while.field] === wait_while.value)) {
        return { ...page, read_at: new Date().toISOString() };
      }
      await sleepWithSignal(Math.min(1000, remaining), ctx?.mcpReq?.signal);
    }
  }));

  server.registerTool("write_table", {
    description: "Add typed columns or upsert 200 rows max. set patches fields by key. on_insert defaults new rows only.",
    inputSchema: writeSchema,
  }, ({ project_root, ...input }) => call(project_root, true, (store, root) => store.write(getRequestOwner(), root, input)));
}
