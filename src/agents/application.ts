import { createHash } from "node:crypto";
import { z } from "zod";
import { getRequestOwner } from "../owner/context.js";
import { prepareWrite } from "../tables/rules.js";
import { TableError, TableNotFoundError, type TableColumns, type TableStore } from "../tables/storePort.js";
import { AgentError } from "./errors.js";
import type { AgentService } from "./service.js";

const name = z.string().min(1);
const manifest = z.strictObject({
  format: z.literal("stageflow.application/v1"),
  agent: z.strictObject({ id: name, name, instructions: name }),
  tables: z.record(name, z.record(name, z.enum(["string", "number", "boolean"]))),
});
type Manifest = z.infer<typeof manifest>;

function checksum(value: Manifest) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function unpack(input: unknown, id: string) {
  const parsed = z.strictObject({ manifest, sha256: name }).safeParse(input);
  if (!parsed.success || parsed.data.manifest.agent.id !== id || checksum(parsed.data.manifest) !== parsed.data.sha256) {
    throw new AgentError("agent.invalid", "Check the application format, agent id and checksum.");
  }
  return parsed.data.manifest;
}

export async function application(
  service: AgentService, tables: TableStore, root: string, id: string, action: string, body: Record<string, unknown>,
) {
  const owner = getRequestOwner();
  const columnsOf = async (table: string) => {
    try {
      const result = await tables.read(owner, root, { table, limit: 0 });
      if ("columns" in result) return result.columns;
      throw new AgentError("agent.invalid", "Missing table schema.");
    } catch (error) {
      if (error instanceof TableNotFoundError) return undefined;
      throw error;
    }
  };
  try {
    const current = await service.get(root, id).catch(error => {
      if (error instanceof AgentError && error.code === "agent.not_found") return undefined;
      throw error;
    });
    if (current && (!current.definition || current.agent.issues.length)) throw new AgentError("agent.invalid", "Review the local agent file first.");
    const local = current?.definition;
    if (action === "export") {
      const names = z.array(name).safeParse(body.tables);
      if (!names.success || !local) throw new AgentError("agent.invalid", "Choose an installed agent and an explicit list of tables.");
      const schemas: Array<[string, TableColumns]> = [];
      for (const table of new Set(names.data)) {
        const columns = await columnsOf(table);
        if (!columns) throw new AgentError("agent.invalid", "Unknown table " + table);
        schemas.push([table, columns]);
      }
      const data: Manifest = {
        format: "stageflow.application/v1", agent: { id, name: local.name, instructions: local.instructions },
        tables: Object.fromEntries(schemas),
      };
      return { manifest: data, sha256: checksum(data) };
    }

    const incoming = unpack(body.application, id);
    const previous = body.previous === undefined ? undefined : unpack(body.previous, id);
    const updates: Partial<Manifest["agent"]> = {};
    const kept: string[] = [];
    const conflicts: string[] = [];
    for (const field of ["name", "instructions"] as const) {
      if (local?.[field] === incoming.agent[field]) continue;
      if (!local || local[field] === previous?.agent[field]) updates[field] = incoming.agent[field];
      else if (previous?.agent[field] === incoming.agent[field]) kept.push(field);
      else conflicts.push(field);
    }
    const additions: Array<{ table: string; columns: TableColumns }> = [];
    for (const [table, columns] of Object.entries(incoming.tables)) {
      const before = await columnsOf(table);
      prepareWrite({ table, columns }, before, () => undefined);
      const added = Object.fromEntries(Object.entries(columns).filter(([column]) => !before || !Object.hasOwn(before, column)));
      if (Object.keys(added).length) additions.push({ table, columns: added });
    }
    const definition = { ...incoming.agent, enabled: false, web_chat: { enabled: false } };
    const checked = await service.validate(root, local ? { ...local, ...updates } : definition);
    if (!checked.definition) throw new AgentError("agent.invalid", "Check the application definition", checked.issues);
    const plan = { create: !current, updates, kept, conflicts, additions };
    if (action === "apply") {
      for (const addition of additions) await tables.write(owner, root, addition);
      if (!current) await service.create(root, definition, { source: "api", author: "application" });
      else if (Object.keys(updates).length) await service.updateApplication(root, id, current.agent.revision, updates);
    }
    return plan;
  } catch (error) {
    if (error instanceof TableError) throw new AgentError("agent.invalid", error.message);
    throw error;
  }
}
