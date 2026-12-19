import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { cacheIssues, clearIssues } from "./issues.mjs";
import { isRepository, runWatches } from "./watch.mjs";
import { isMain } from "./isMain.mjs";

const columns = {
  repo: "string", snapshot: "string", observed_at: "string", kind: "string", url: "string",
  ref: "string", state: "string", updated_at: "string", branch: "string", sha: "string",
  mentions: "string", topics: "string", screening: "string",
  issues: "number", pull_requests: "number", runs: "number", failed_workflows: "number", more_open: "boolean", more_runs: "boolean",
};

async function page(endpoint, githubToken) {
  const response = await fetch("https://api.github.com/repos/" + endpoint, {
    method: "GET", headers: { "User-Agent": "stageflow-frosty", ...(githubToken ? { Authorization: "Bearer " + githubToken } : {}) },
    redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${endpoint} returned ${response.status}. Check the repository and public API rate limit.`);
  return { data: await response.json(), more: response.headers.get("link")?.includes('rel="next"') ?? false };
}

function failedWorkflows(runs) {
  const latest = new Map();
  for (const run of runs) {
    if (!run.conclusion) continue;
    const prior = latest.get(run.workflow_id);
    if (!prior || run.run_number > prior.run_number) latest.set(run.workflow_id, run);
  }
  return [...latest.values()].filter((run) => run.conclusion === "failure").length;
}

// Emit only local vocabulary in a fixed order. A match is a lead, not proof of a dependency.
const topics = [
  "accessibility", "build", "ci", "dependencies", "docs", "high contrast", "installer",
  "packaging", "release", "shell", "snapshots", "test", "tests", "theme", "upgrade",
];
function hints(title, repo, inventory) {
  const text = " " + (title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  const matches = term => text.includes(" " + term.replace(/[^a-z0-9]+/g, " ") + " ");
  return {
    mentions: inventory.filter(name => name !== repo && matches(name.split("/")[0] === repo.split("/")[0] ? name.split("/")[1] : name)).slice(0, 5).join(", "),
    topics: topics.filter(matches).join(", "),
  };
}

async function snapshot(repo, previous, inventory, screening, github) {
  const get = endpoint => page(endpoint, github?.token);
  const { data } = await get(repo);
  if (data.full_name.toLowerCase() !== repo || data.private !== (github?.privateRepos?.has(repo) ?? false)) {
    throw new Error("Repository name or visibility changed. Review the collection list.");
  }
  const branch = data.default_branch;
  const open = await get(repo + "/issues?state=open&sort=updated&direction=desc&per_page=100");
  const runs = await get(repo + "/actions/runs?per_page=10&branch=" + encodeURIComponent(branch));
  const pulls = open.data.filter((item) => item.pull_request).length;
  const shared = { repo, snapshot: randomUUID(), observed_at: new Date().toISOString() };
  const row = (item, fields) => ({ ...shared, url: item.html_url, updated_at: item.updated_at, ...fields });
  const summary = row(data, {
    kind: "repository", state: data.archived ? "archived" : "active", branch,
    issues: open.data.length - pulls, pull_requests: pulls, runs: runs.data.workflow_runs.length,
    failed_workflows: failedWorkflows(runs.data.workflow_runs),
    more_open: open.more, more_runs: runs.more,
  });
  // Keep contributor prose out of shared tables, including when the local cache is enabled.
  const results = screening ? await (screening.cache ?? cacheIssues)(screening.project, repo, shared.snapshot, open.data, screening.key) : [];
  const details = [
    ...open.data.map((item, slot) => row(item, {
      screening: results[slot] ?? "",
      kind: item.pull_request ? "pull_request" : "issue", ref: repo + "#" + item.number, state: item.state,
      ...hints(item.title, repo, inventory),
    })),
    ...runs.data.workflow_runs.map((run) => row(run, {
      kind: "run", ref: repo + "/actions/runs/" + run.id, state: run.conclusion ?? run.status, sha: run.head_sha, branch,
    })),
  ];
  // Tables patch rows. Reuse bounded slots and clear fields when a slot changes kind or leaves the page.
  const rows = [{ key: repo, set: summary }];
  const empty = { repo, kind: "stale", state: "stale", snapshot: "", observed_at: "", updated_at: "", url: "", ref: "", sha: "", branch: "", mentions: "", topics: "", screening: "" };
  const oldCount = previous ? previous.issues + previous.pull_requests + previous.runs : 0;
  const count = Math.max(details.length, Math.min(110, oldCount));
  for (let i = 0; i < count; i++) {
    rows.push({ key: repo + ":" + i, set: { ...empty, ...details[i] } });
  }
  return rows;
}

export async function collect(project, names, base, token, due = false, screening, github) {
  const full = names.map(name => (name.includes("/") ? name : "frostyard/" + name).toLowerCase());
  const publicWatches = due && github?.publicWatches === true;
  if (!project || (!names.length && !publicWatches) || full.some(name => !isRepository(name))) {
    throw new Error("Use github.mjs [--due [--public-watches]] [--screen-issues] PROJECT REPO [REPO ...] with short repository names under frostyard or full owner/name.");
  }
  const client = new Client({ name: "frosty-github", version: "1" });
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { project_root: path.resolve(project), ...args } });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (due) {
    const url = new URL("/api/agents/frosty", base);
    url.searchParams.set("project_root", path.resolve(project));
    const response = await fetch(url, { headers, redirect: "error" });
    if (!response.ok) throw new Error("Cannot check Frosty on this Host.");
    const { agent, definition } = await response.json();
    if (!agent.enabled) {
      console.log("Skipping repository watches because Frosty is disabled.");
      return;
    }
    const grant = definition.tools.stageflow;
    if (!["read_table", "write_table"].every((tool) =>
      grant?.groups.includes("tables") || grant?.tools.includes(tool))) {
      throw new Error("Frosty needs both table tools to manage watches.");
    }
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables", base), {
      requestInit: { headers },
    }));
    const tables = new Set();
    let after;
    do {
      const page = await call("read_table", { after });
      for (const name of page.tables) tables.add(name);
      after = page.next_key;
    } while (after);
    async function read(table, where) {
      const records = new Map();
      if (!tables.has(table)) return records;
      let after;
      do {
        const page = await call("read_table", { table, where, after });
        for (const { key, values } of page.rows) records.set(key, values);
        after = page.next_key;
      } while (after);
      return records;
    }
    const previous = await read("github", { kind: "repository" });
    const repositories = new Set(full);
    let inventory;
    async function refresh(key) {
      inventory ??= [...(await read("repositories")).keys()].filter(name => /^[a-z0-9-]+\/[a-z0-9_.-]{1,100}$/.test(name));
      const rows = await snapshot(key, previous.get(key), inventory, screening && { project, ...screening },
        repositories.has(key) ? github : undefined);
      if (!screening) await clearIssues(project, key);
      await call("write_table", { table: "github", columns, rows });
      const { repo, observed_at, branch, issues, pull_requests, runs, more_open, more_runs } = rows[0].set;
      console.log(JSON.stringify({ repo, observed_at, branch, issues, pull_requests, runs, more_open, more_runs }));
      return rows[0].set;
    }
    if (due) return await runWatches({ repositories, read, call, refresh, previous, publicWatches });
    for (const key of repositories) await refresh(key);
  } finally {
    await client.close();
  }
}

async function main() {
  const due = process.argv[2] === "--due";
  const args = process.argv.slice(due ? 3 : 2);
  const publicWatches = due && args[0] === "--public-watches";
  if (publicWatches) args.shift();
  const screen = args[0] === "--screen-issues";
  const [project, ...names] = args.slice(screen ? 1 : 0);
  const github = { publicWatches };
  if (names[0] === "--targets") {
    if (names.length !== 2) throw Error("Supply one local targets file.");
    const list = JSON.parse(await readFile(names[1], "utf8"));
    names.splice(0, 2, ...list.map(r => r.repo));
    github.token = process.env.FROSTY_GITHUB_TOKEN;
    github.privateRepos = new Set(list.filter(r => r.private === true).map(r => r.repo.toLowerCase()));
  }
  await collect(project, names, process.env.STAGEFLOW_URL || "http://127.0.0.1:3847", process.env.STAGEFLOW_CONTROL_TOKEN,
    due, screen ? { key: process.env.TYPESAFE_API_KEY } : undefined, github);
}

if (isMain(import.meta)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
