import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const columns = {
  repo: "string", snapshot: "string", observed_at: "string", kind: "string", url: "string",
  title: "string", state: "string", updated_at: "string", branch: "string", sha: "string",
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

async function snapshot(name) {
  const repo = "frostyard/" + name.toLowerCase();
  const { data } = await page(repo);
  if (data.private !== false || data.full_name.toLowerCase() !== repo) throw new Error("Expected a public Frostyard repository.");
  const open = await page(repo + "/issues?state=open&sort=updated&direction=desc&per_page=100");
  const runs = await page(repo + "/actions/runs?per_page=10");
  const pulls = open.data.filter((item) => item.pull_request).length;
  const shared = { repo, snapshot: randomUUID(), observed_at: new Date().toISOString() };
  const row = (key, item, fields) => ({
    key, set: { ...shared, url: item.html_url, updated_at: item.updated_at, ...fields },
  });
  return [
    row(repo, data, {
      kind: "repository", title: data.full_name, state: data.archived ? "archived" : "active",
      issues: open.data.length - pulls, pull_requests: pulls, runs: runs.data.workflow_runs.length,
      branch: data.default_branch, more_open: open.more, more_runs: runs.more,
    }),
    ...open.data.map((item) => row(repo + "#" + item.number, item, {
      kind: item.pull_request ? "pull_request" : "issue", title: item.title, state: item.state,
    })),
    ...runs.data.workflow_runs.map((run) => row(repo + "/actions/runs/" + run.id, run, {
      kind: "run", title: run.name ?? run.path, state: run.conclusion ?? run.status,
      sha: run.head_sha, branch: run.head_branch ?? "",
    })),
  ];
}

export async function collect(project, names, base, token) {
  if (!project || !names.length || names.some((name) => !/^[a-z0-9_.-]+$/i.test(name) || name === "." || name === "..")) {
    throw new Error("Use github.mjs PROJECT REPO [REPO ...] with short repository names under frostyard.");
  }
  const client = new Client({ name: "frosty-github", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables", base), {
      requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    }));
    for (const name of names) {
      const rows = await snapshot(name);
      const result = await client.callTool({
        name: "write_table", arguments: { project_root: path.resolve(project), table: "github", columns, rows },
      });
      if (result.isError) throw new Error(result.content[0].text);
      const { repo, observed_at, issues, pull_requests, runs, more_open, more_runs } = rows[0].set;
      console.log(JSON.stringify({ repo, observed_at, issues, pull_requests, runs, more_open, more_runs }));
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
