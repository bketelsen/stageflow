import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const columns = {
  repo: "string", snapshot: "string", observed_at: "string", kind: "string", url: "string",
  ref: "string", state: "string", updated_at: "string", branch: "string", sha: "string",
  issues: "number", pull_requests: "number", runs: "number", more_open: "boolean", more_runs: "boolean",
};

async function page(endpoint) {
  const response = await fetch("https://api.github.com/repos/" + endpoint, {
    method: "GET", headers: { "User-Agent": "stageflow-frosty" },
    redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub GET ${endpoint} returned ${response.status}. Check the repository and public API rate limit.`);
  return { data: await response.json(), more: response.headers.get("link")?.includes('rel="next"') ?? false };
}

async function snapshot(name, previous) {
  const repo = "frostyard/" + name.toLowerCase();
  const { data } = await page(repo);
  if (data.private !== false || data.full_name.toLowerCase() !== repo) throw new Error("Expected a public Frostyard repository.");
  const branch = data.default_branch;
  const open = await page(repo + "/issues?state=open&sort=updated&direction=desc&per_page=100");
  const runs = await page(repo + "/actions/runs?per_page=10&branch=" + encodeURIComponent(branch));
  const pulls = open.data.filter((item) => item.pull_request).length;
  const shared = { repo, snapshot: randomUUID(), observed_at: new Date().toISOString() };
  const row = (item, fields) => ({ ...shared, url: item.html_url, updated_at: item.updated_at, ...fields });
  const summary = row(data, {
    kind: "repository", state: data.archived ? "archived" : "active", branch,
    issues: open.data.length - pulls, pull_requests: pulls, runs: runs.data.workflow_runs.length,
    more_open: open.more, more_runs: runs.more,
  });
  // The repository owns the branch name. Never copy contributor titles, run names or fork branch names.
  const details = [
    ...open.data.map((item) => row(item, {
      kind: item.pull_request ? "pull_request" : "issue", ref: repo + "#" + item.number, state: item.state,
    })),
    ...runs.data.workflow_runs.map((run) => row(run, {
      kind: "run", ref: repo + "/actions/runs/" + run.id, state: run.conclusion ?? run.status, sha: run.head_sha, branch,
    })),
  ];
  // Tables patch rows. Reuse bounded slots and clear fields when a slot changes kind or leaves the page.
  const rows = [{ key: repo, set: summary }];
  const empty = { repo, kind: "stale", state: "stale", snapshot: "", observed_at: "", updated_at: "", url: "", ref: "", sha: "", branch: "" };
  const oldCount = previous ? previous.issues + previous.pull_requests + previous.runs : 0;
  const count = Math.max(details.length, Math.min(110, oldCount));
  for (let i = 0; i < count; i++) {
    rows.push({ key: repo + ":" + i, set: { ...empty, ...details[i] } });
  }
  return rows;
}

export async function collect(project, names, base, token) {
  if (!project || !names.length || names.some((name) => !/^[a-z0-9_.-]+$/i.test(name) || name === "." || name === "..")) {
    throw new Error("Use github.mjs PROJECT REPO [REPO ...] with short repository names under frostyard.");
  }
  const client = new Client({ name: "frosty-github", version: "1" });
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { project_root: path.resolve(project), ...args } });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables", base), {
      requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    }));
    const previous = new Map();
    let after;
    do {
      const page = await call("read_table", { after });
      if (page.tables.includes("github")) {
        let cursor;
        do {
          const result = await call("read_table", { table: "github", where: { kind: "repository" }, after: cursor });
          for (const { key, values } of result.rows) previous.set(key, values);
          cursor = result.next_key;
        } while (cursor);
        break;
      }
      after = page.next_key;
    } while (after);
    for (const name of new Set(names.map((name) => name.toLowerCase()))) {
      const rows = await snapshot(name, previous.get("frostyard/" + name));
      await call("write_table", { table: "github", columns, rows });
      const { repo, observed_at, branch, issues, pull_requests, runs, more_open, more_runs } = rows[0].set;
      console.log(JSON.stringify({ repo, observed_at, branch, issues, pull_requests, runs, more_open, more_runs }));
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [project, ...names] = process.argv.slice(2);
  collect(project, names, process.env.STAGEFLOW_URL || "http://127.0.0.1:3847", process.env.STAGEFLOW_CONTROL_TOKEN)
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
