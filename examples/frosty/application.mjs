import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { activateReport } from "./daily.mjs";

const [action, dir, project, ...args] = process.argv.slice(2);
const base = process.env.STAGEFLOW_URL || "http://127.0.0.1:3847";
const headers = process.env.STAGEFLOW_CONTROL_TOKEN ? { Authorization: "Bearer " + process.env.STAGEFLOW_CONTROL_TOKEN } : {};
const client = new Client({ name: "frosty-application", version: "1" });
const schemas = [
  "findings", "repositories", "groups", "memberships", "relationships", "knowledge", "knowledge_scope",
  "github_watch", "github", "initiatives", "milestones", "milestone_links", "delivery_specs", "delivery_targets",
  "delivery_requests", "delivery_history", "pr_reviews",
];
const helpers = [
  "README.md", "application.mjs", "share.mjs", "daily.mjs", "isMain.mjs", "frosty_research.agent.yaml",
  "read_issue.function.yaml", "github.mjs", "githubMcp.mjs", "githubTools.mjs", "githubReruns.mjs", "watch.mjs", "issues.mjs", "portfolio.mjs", "operator.mjs", "frosty",
  "review.mjs", "frosty-pr-review.pipeline.yaml", "frosty_partner.agent.yaml",
  "dispatch.mjs", "delivery.mjs", "evidence.mjs", "publish.mjs", "replay.mjs", "ci.mjs", "overview.oui", "frosty_overview.function.yaml",
];
const inventory = files => files.map(([name, bytes]) => createHash("sha256").update(bytes).digest("hex") + "  " + name + "\n").join("");

async function request(route, body) {
  const url = new URL("/api/" + route, base);
  url.searchParams.set("project_root", resolve(project));
  const response = await fetch(url, {
    headers: { ...headers, "Content-Type": "application/json" }, redirect: "error",
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.message || result.code || response.statusText);
  return result;
}

async function call(name, args, missing) {
  const result = await client.callTool({ name, arguments: { project_root: resolve(project), ...args } });
  const data = JSON.parse(result.content[0].text);
  if (result.isError && missing && data.code === missing) return undefined;
  if (result.isError) throw Error(data.message ?? data.code);
  return data;
}

function versioned(report) {
  const names = new Map();
  const canonical = (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
  const functions = report.functions.map(fn => {
    const identity = { ...fn, id: "", tool_name: "", timeout_ms: Math.min(5000, fn.timeout_ms ?? 5000), capabilities: [], bindings: [] };
    const id = "app_" + createHash("sha256").update(JSON.stringify(identity, canonical)).digest("hex").slice(0, 24);
    names.set(fn.id, id);
    return { ...identity, id, tool_name: id };
  });
  const bindings = report.manifest.bindings.map(b => ({ ...b, function: names.get(b.function) }));
  // Only rewrite the literal first argument of an OpenUI Query assignment.
  const content = report.content.replace(/^(\s*[\w$]+\s*=\s*@?Query\s*\(\s*)(["'])([a-z][a-z0-9_]*)\2/gm,
    (text, prefix, quote, name) => names.has(name) ? prefix + quote + names.get(name) + quote : text);
  return { ...report, content, functions, manifest: { ...report.manifest, bindings } };
}

function report({ id, title, content, manifest, functions }) {
  const { format, library, bindings, refresh, actions } = manifest;
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || !bindings?.length || actions?.some(a => a.type !== "message")) {
    throw Error("Choose a table report with optional message drafts.");
  }
  const attachments = [];
  for (const binding of bindings) {
    const fn = functions.find(f => f.id === binding.function);
    if (!binding.table || !fn || fn.kind !== "tool" || fn.capabilities?.length || fn.bindings?.length) {
      throw Error("Only table bindings with no-access formatters travel.");
    }
    if (!attachments.some(f => f.id === fn.id)) {
      attachments.push(fn);
    }
  }
  return JSON.parse(JSON.stringify({ id, title, content, manifest: { format, library, bindings, refresh, actions }, functions: attachments }));
}

async function exportReport(id, optional = false) {
  const key = "agent:frosty/" + id;
  const item = await call("get_artifact", { key }, optional ? "artifact.not_found" : undefined);
  if (!item) return;
  if (item.scope !== "project" || item.kind !== "live.declarative") {
    if (optional) return { incompatible: true };
    throw Error("Expected a project report.");
  }
  const program = await call("get_artifact", { key, view: "content", version: item.version });
  if (program.truncated) throw Error("Report program is incomplete.");
  const functions = [];
  for (const name of new Set(item.live.bindings.map(b => b.function))) {
    functions.push((await request("functions/" + encodeURIComponent(name))).definition);
  }
  try {
    return report({ id, title: item.title, manifest: item.live, content: program.text, functions });
  } catch (error) {
    if (optional) return { incompatible: true };
    throw error;
  }
}

async function pack() {
  const reports = [];
  const tables = new Set();
  let after;
  do {
    const page = await call("read_table", { after });
    for (const name of page.tables) if (schemas.includes(name)) tables.add(name);
    after = page.next_key;
  } while (after);
  for (const id of new Set(args)) {
    const view = await exportReport(id);
    reports.push(view);
    for (const binding of view.manifest.bindings) tables.add(binding.table);
  }
  const application = await request("agents/frosty/application/export", { tables: [...tables] });
  const files = [["application.json", JSON.stringify({ application, reports }, null, 2) + "\n"]];
  for (const name of helpers) files.push(["support/" + name, await readFile(new URL(name, import.meta.url))]);
  files.push(["support/package.json", JSON.stringify({
    private: true, type: "module", engines: { node: ">=24" },
    dependencies: { "@modelcontextprotocol/client": "2.3.1", "@modelcontextprotocol/server": "2.4.0", zod: "4.6.6", yaml: "2.9.1", "better-sqlite3": "13.0.3" },
  }, null, 2) + "\n"]);
  await mkdir(dir);
  await mkdir(join(dir, "support"));
  for (const [name, bytes] of files) await writeFile(join(dir, name), bytes, { mode: name === "support/frosty" ? 0o755 : 0o644 });
  await writeFile(join(dir, "SHA256SUMS"), inventory(files));
  console.log("Review application.json and support/ before sharing.");
}

async function load(folder) {
  const files = [];
  const sums = await readFile(join(folder, "SHA256SUMS"), "utf8");
  const names = new Set();
  if (!(await lstat(join(folder, "support"))).isDirectory()) throw Error("Expected a support folder.");
  for (const line of sums.trimEnd().split("\n")) {
    const name = /^[a-f0-9]{64}  (application\.json|support\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)$/.exec(line)?.[1];
    if (!name || names.has(name) || !(await lstat(join(folder, name))).isFile()) throw Error("Check SHA256SUMS.");
    names.add(name);
    files.push([name, await readFile(join(folder, name))]);
  }
  if (files[0]?.[0] !== "application.json" || inventory(files) !== sums) throw Error("Check SHA256SUMS in " + folder);
  const { application, reports } = JSON.parse(files[0][1].toString());
  return { application, reports: reports.map(report).map(versioned) };
}

async function main() {
  if (action === "schedule" && project && dir && args.length >= 2 && args.length <= 3) {
    const [id, cron, timezone] = args;
    const { reports } = await load(dir);
    const selected = reports.find(r => r.id === id);
    if (!selected) throw Error("Choose a report in this application.");
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=artifacts", base), { requestInit: { headers } }));
    if (cron !== "off" && !isDeepStrictEqual(selected, await exportReport(id))) throw Error("Review the installed report before scheduling it.");
    const params = cron === "off" ? { remove: true } : { cron, timezone };
    console.log(JSON.stringify(await call("schedule_artifact", { key: "agent:frosty/" + id, ...params })));
    return;
  }
  if (!project || !dir || !["pack", "preview", "apply", "activate"].includes(action) || (action !== "pack" && args.length > 1)) {
    throw Error("Use pack DIR PROJECT [REPORT ...] or preview|apply|activate DIR PROJECT [PREVIOUS_DIR] or schedule DIR PROJECT REPORT CRON|off [ZONE].");
  }
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables,artifacts", base), { requestInit: { headers } }));
  if (action === "pack") return pack();
  const { application, reports } = await load(dir);
  const previous = args[0] ? await load(args[0]) : undefined;
  const plan = await request("agents/frosty/application/" + (action === "apply" ? "apply" : "preview"), {
    application, previous: previous?.application,
  });
  console.log(JSON.stringify({ ...plan, reports: reports.map(r => r.id) }, null, 2));
  if (action !== "activate") return;
  if (plan.create || plan.additions.length) throw Error("Apply the package first.");
  const local = await request("agents/frosty");
  const tools = local.definition.tools.stageflow;
  if (!tools.groups.includes("tables") && !tools.tools.includes("read_table")) throw Error("Grant read_table locally before activating reports.");
  for (const view of reports) {
    const before = previous?.reports.find(r => r.id === view.id);
    const installed = await exportReport(view.id, true);
    const changed = installed && !isDeepStrictEqual(view, installed);
    if (changed && !isDeepStrictEqual(before, installed)) {
      console.warn("Keeping local report " + view.id);
      continue;
    }
    await activateReport(call, request, resolve(project), view, Boolean(changed));
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
