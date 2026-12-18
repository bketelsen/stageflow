import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineTableStoreConformance } from "../src/conformance/index.js";
import { MemoryTableStore } from "../src/kernel/index.js";
import { LOCAL_OWNER } from "../src/owner/ownerScope.js";
import { SqliteTableStore } from "../src/tables/sqliteStore.js";

defineTableStoreConformance("memory", async () => ({
  store: new MemoryTableStore(), project: "/one", other: "/two",
}));

describe("local project tables", () => {
  let home: string;
  async function setup() {
    home = await mkdtemp(path.join(tmpdir(), "sf-tables-"));
    const project = path.join(home, "one");
    const other = path.join(home, "two");
    await Promise.all([mkdir(project), mkdir(other)]);
    return { store: new SqliteTableStore(home), project, other };
  }

  afterEach(() => rm(home, { recursive: true, force: true }));
  defineTableStoreConformance("SQLite", setup);

  it("reopens the same data through a project alias", async () => {
    const { project, store } = await setup();
    const alias = path.join(home, "alias");
    await symlink(project, alias, "junction");
    await store.write(LOCAL_OWNER, project, { table: "tasks", columns: { title: "string" } });
    expect(await new SqliteTableStore(home).read(LOCAL_OWNER, alias, {})).toEqual({ tables: ["tasks"] });
  });

  it("keeps the missing project path out of errors", async () => {
    const { project, store } = await setup();
    await rm(project, { recursive: true });
    await expect(store.read(LOCAL_OWNER, project, {})).rejects.toThrow(/^Project directory is unavailable\.$/);
    await expect(store.write(LOCAL_OWNER, project, { table: "tasks" })).rejects.toThrow(/^Project directory is unavailable\.$/);
  });
});
