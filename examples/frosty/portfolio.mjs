import { readFile } from "node:fs/promises";
import Database from "better-sqlite3";
import { withHost } from "./delivery.mjs";
import { isMain } from "./isMain.mjs";

const columns = {
  repositories: "repo purpose criticality lifecycle priority source",
  groups: "name purpose",
  memberships: "repo group",
  relationships: "from_repo relation to_repo status source",
  knowledge: "ref type title body rationale status source created_at updated_at review_at review_trigger supersedes",
  knowledge_scope: "ref scope target",
};

function portfolio(db, links) {
  const rows = Object.fromEntries(Object.keys(columns).map(name => [name, []]));
  function add(table, key, fields) {
    const values = Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
    rows[table].push({ key, set: {}, on_insert: values });
  }
  const repositories = new Map();
  const groups = new Map();
  const ref = id => "openbot-" + id;
  for (const { id, ...r } of db.prepare("SELECT id, repo, purpose, criticality, lifecycle, priority, source FROM frostyard_repositories").all()) {
    repositories.set(id, r.repo);
    add("repositories", r.repo.toLowerCase(), r);
  }
  for (const { id, name, purpose } of db.prepare("SELECT id, name, purpose FROM frostyard_groups").all()) {
    groups.set(id, name);
    add("groups", name, { name, purpose });
  }
  for (const m of db.prepare("SELECT repo_id, group_id FROM frostyard_group_memberships").all()) {
    const repo = repositories.get(m.repo_id);
    const group = groups.get(m.group_id);
    if (!repo || !group) throw Error("Unknown membership target.");
    add("memberships", repo + "|" + group, { repo, group });
  }
  const notes = db.prepare(`SELECT id, type, title, body, rationale, status, source,
    created_at, updated_at, review_at, review_trigger, supersedes FROM frostyard_knowledge`).all();
  const ids = new Set(notes.map(n => n.id));
  for (const { id, supersedes, ...note } of notes) {
    if (supersedes != null && !ids.has(supersedes)) throw Error("Unknown superseded note.");
    add("knowledge", ref(id), { ref: ref(id), ...note, supersedes: supersedes == null ? null : ref(supersedes) });
  }
  for (const { knowledge_id, scope, target_id } of db.prepare("SELECT knowledge_id, scope, target_id FROM frostyard_knowledge_scope").all()) {
    const target = scope === "organization" ? "*" : scope === "repository" ? repositories.get(target_id)
      : scope === "group" ? groups.get(target_id) : undefined;
    if (!target || !ids.has(knowledge_id)) throw Error("Unknown knowledge scope or note.");
    add("knowledge_scope", [ref(knowledge_id), scope, target].join("|"), { ref: ref(knowledge_id), scope, target });
  }
  // The export describes direct links in prose. Keep the operator's interpretation separate from membership.
  const names = new Set(repositories.values());
  for (const { from_repo, relation, to_repo, status, source } of links) {
    if (!names.has(from_repo) || !names.has(to_repo) || !relation || !status || !source) {
      throw Error("Each relationship needs two known repositories, a relation, status and source.");
    }
    add("relationships", [from_repo, relation, to_repo].join("|"), { from_repo, relation, to_repo, status, source });
  }
  return rows;
}

async function main() {
  const [project_root, file, relationships, extra] = process.argv.slice(2);
  if (!project_root || !file || extra) throw Error("Use portfolio.mjs PROJECT DATABASE [RELATIONSHIPS.json]");
  const links = relationships ? JSON.parse(await readFile(relationships, "utf8")) : [];
  const db = new Database(file, { readonly: true, fileMustExist: true });
  let tables;
  try {
    tables = db.transaction(() => portfolio(db, links))();
  } finally {
    db.close();
  }
  await withHost(async call => {
    for (const [table, rows] of Object.entries(tables)) {
      const schema = Object.fromEntries(columns[table].split(" ").map(field => [field, "string"]));
      let inserted = 0;
      for (let i = 0; i === 0 || i < rows.length; i += 200) {
        const result = await call("write_table", { project_root, table, columns: schema, rows: rows.slice(i, i + 200) });
        inserted += result.inserted;
      }
      console.log(table, inserted, "inserted,", rows.length - inserted, "already present");
    }
  });
}

if (isMain(import.meta)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
