import { beforeEach, describe, expect, it } from "vitest";
import { ownerScope } from "../owner/ownerScope.js";
import { TableError, type TableStore, type TableWrite } from "../tables/storePort.js";

export function defineTableStoreConformance(
  name: string,
  setup: () => Promise<{ store: TableStore; project: string; other: string }>,
): void {
  describe(`TableStore: ${name}`, () => {
    const owner = ownerScope("first");
    const table = "findings";
    const input: TableWrite = {
      table,
      columns: { status: "string", log: "number" },
      rows: [{ key: "a", set: { log: 1 }, on_insert: { status: "open" } }],
    };
    let store: TableStore;
    let project: string;
    let other: string;
    beforeEach(async () => {
      ({ store, project, other } = await setup());
    });

    it("keeps owner and project scopes separate", async () => {
      await store.write(owner, project, input);
      expect(await store.read(owner, project, {})).toEqual({ tables: [table] });
      expect(await store.read(ownerScope("second"), project, {})).toEqual({ tables: [] });
      expect(await store.read(owner, other, {})).toEqual({ tables: [] });
    });

    it("applies insert defaults once and preserves a later disposition on replay", async () => {
      expect(await store.write(owner, project, input)).toEqual({ inserted: 1, updated: 0 });
      await store.write(owner, project, {
        table, columns: { held: "boolean" }, rows: [{ key: "a", set: { status: "deferred", held: true } }],
      });
      expect(await store.write(owner, project, input)).toEqual({ inserted: 0, updated: 1 });
      expect(await store.read(owner, project, { table })).toEqual({
        table, columns: { ...input.columns, held: "boolean" },
        rows: [{ key: "a", values: { status: "deferred", log: 1, held: true } }],
      });
    });

    it("rolls back a failed first write and any subsequent changes to columns and rows", async () => {
      const bad: TableWrite = {
        table, columns: { note: "string" },
        rows: [{ key: "a", set: { note: "pending" } }, { key: "b", set: { note: true } }],
      };
      await expect(store.write(owner, project, bad)).rejects.toThrow(/note/);
      expect(await store.read(owner, project, {})).toEqual({ tables: [] });
      await store.write(owner, project, input);
      const before = await store.read(owner, project, { table });
      await expect(store.write(owner, project, bad)).rejects.toThrow(TableError);
      await expect(store.write(owner, project, { table, columns: { log: "string" } })).rejects.toThrow(/log/);
      await expect(store.read(owner, project, { table, where: { missing: true } })).rejects.toThrow(/missing/);
      expect(await store.read(owner, project, { table })).toEqual(before);
    });

    it("paginates matching rows in key order and treats names as data", async () => {
      const query = { table: "job's queue", where: { done: false }, limit: 1 };
      await store.write(owner, project, { table: query.table, columns: { done: "boolean" } });
      await store.write(owner, project, {
        table: query.table, rows: ["c", "a", "b"].map((key) => ({ key, set: { done: key === "b" } })),
      });
      expect(await store.read(owner, project, query)).toMatchObject({ rows: [{ key: "a" }], next_key: "a" });
      const last = await store.read(owner, project, { ...query, after: "a" });
      expect(last).toMatchObject({ rows: [{ key: "c" }] });
      expect(last).not.toHaveProperty("next_key");
    });

    it("returns only the schema for a named table with limit zero", async () => {
      await store.write(owner, project, input);
      const query = { table, limit: 0 };
      expect(await store.read(owner, project, query)).toEqual({ table, columns: input.columns, rows: [] });
      await expect(store.read(owner, other, query)).rejects.toThrow(TableError);
      await expect(store.read(owner, project, { limit: 0 })).rejects.toThrow(TableError);
    });

    it("pages table names in key order", async () => {
      await store.write(owner, project, { ...input, table: "z" });
      await store.write(owner, project, input);
      expect(await store.read(owner, project, { limit: 1 })).toEqual({ tables: [table], next_key: table });
      expect(await store.read(owner, project, { limit: 1, after: table })).toEqual({ tables: ["z"] });
    });

    it("continues after a page of misses and matches every field literally", async () => {
      const rows = Array.from({ length: 200 }, (_, i) => ({
        key: String(i).padStart(3, "0"), set: { status: "open", log: i },
      }));
      await store.write(owner, project, { ...input, rows });
      const where = { status: "open", log: 199, 'a."b"': false };
      await store.write(owner, project, {
        table, columns: { 'a."b"': "boolean" }, rows: [{ key: "200", set: where }],
      });
      const query = { table, limit: 1, where };
      expect(await store.read(owner, project, query)).toMatchObject({ rows: [], next_key: "199" });
      const end = await store.read(owner, project, { ...query, after: "199" });
      expect(end).toMatchObject({ rows: [{ key: "200", values: where }] });
      expect(end).not.toHaveProperty("next_key");
    });

    it("rejects oversized batches, schemas and merged rows atomically", async () => {
      const row = { key: "a", set: { status: "x".repeat(20_000) } };
      const columns = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [String(i), "string" as const]));
      for (const change of [
        { rows: Array(201).fill({ ...row, set: {} }) }, { rows: Array(55).fill(row) },
        { columns }, { rows: [{ ...row, key: "a".repeat(513) }] },
      ]) {
        await expect(store.write(owner, project, { ...input, ...change })).rejects.toThrow(TableError);
      }
      expect(await store.read(owner, project, {})).toEqual({ tables: [] });
      await store.write(owner, project, { ...input, rows: [row] });
      const before = await store.read(owner, project, { table });
      await expect(store.write(owner, project, {
        table, columns: { note: "string" }, rows: [{ key: "a", set: { note: row.set.status } }],
      })).rejects.toThrow(TableError);
      expect(await store.read(owner, project, { table })).toEqual(before);
    });
  });
}
