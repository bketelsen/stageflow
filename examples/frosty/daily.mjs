import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { defaults, watchColumns } from "./watch.mjs";
import { historyColumns, requestColumns } from "./dispatch.mjs";
import { reviewColumns } from "./review.mjs";

const sections = [
  ["delivery_requests", "Delivery requests", requestColumns, ["key", "drafts", "mode", "status", "withdraw", "error"]],
  ["pr_reviews", "Pull request reviews", reviewColumns, ["key", "repo", "number", "status", "verdict", "summary", "run_id", "error"]],
  ["initiatives", "Direction", "title goal_ref outcome status capacity", ["title", "goal_ref", "outcome", "status", "capacity"]],
  ["milestones", "Milestones", "initiative title acceptance status evidence prerequisites", ["title", "status", "acceptance", "evidence", "prerequisites"]],
  ["milestone_links", "Related work", "milestone ref relation url", ["milestone", "relation", "ref"]],
  ["findings", "Decisions", "status reason revisit evidence", ["key", "status", "reason", "revisit"]],
  ["delivery_specs", "Delivery drafts", "repo spec coder reviewer", ["key", "repo", "coder", "reviewer", "spec"]],
  ["delivery_history", "Delivery history", historyColumns, ["draft", "repo", "status", "error", "url", "run_id", "updated_at"]],
  ["github_watch", "Repository watches", watchColumns, ["key", "attention", "last_success", "next_due"]],
  ["delivery_targets", "Local checks", "repo branch check baseline checked_at visibility", ["repo", "branch", "check", "baseline", "checked_at"]],
];

const actions = [
  ["week", "Plan this week", "Check the latest evidence and our capacity. What one investigation matters most this week? Explain what to defer. Read only."],
  ["evidence", "Check progress", "Read the latest milestones and linked work. What evidence is missing and what should we check next?"],
  ["triage", "Review alerts", "Which repository alerts need attention? Check watch freshness and earlier decisions before recommending action."],
  ["delivery", "Review drafts", "List current drafts, target branches, checks and model choices. Compare to the milestones. Do not start work."],
  ["queues", "Check queues", "Check delivery requests, receipts and PR reviews. Show what needs me, with links, errors and next steps. Read only."],
  ["withdraw", "Withdraw a batch", "Show active batches and ask me which request key to withdraw. Wait for my choice before changing anything."],
].map(([id, label, template]) => ({ id, label, template, type: "message" }));

function format(page, table, fields, filter) {
  const rows = [];
  let active = 0;
  let alerts = 0;
  let lastPass;
  for (const { key, values } of page.rows) {
    if (table === "github_watch" && key === "worker") {
      lastPass = values.last_pass;
      continue;
    }
    const row = {};
    for (const field of fields) {
      const value = field === "key" ? key : String(values[field] || "—");
      row[field] = value.length > 320 ? Array.from(value).slice(0, 320).join("") + "…" : value;
    }
    if (table === "github_watch") {
      if (values.enabled) active++;
      const overdue = Date.parse(values.next_due) < Date.parse(page.read_at);
      const attention = values.error || overdue || values.attention || !values.last_success;
      if (values.enabled && attention) alerts++;
      if (filter === "attention" && (!values.enabled || !attention)) continue;
      row.attention = !values.enabled ? "Paused" : [values.error, overdue ? "Overdue" : "", values.attention].filter(Boolean).join(" · ") || (values.last_success ? "No alert" : "Awaiting data");
    }
    rows.push(row);
  }
  if (table === "delivery_history") rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const count = rows.length;
  const stamp = table === "github_watch" ? "Last pass · " + (lastPass || "unknown") : "";
  const note = page.next_key ? "Partial page · " + page.rows.length + " records scanned" : "";
  return { rows, active, alerts, count, note: [stamp, note].filter(Boolean).join(" · ") || (count ? "" : "Nothing to show") };
}

export function dailyView() {
  const functions = [];
  const bindings = [];
  const cards = [];
  const program = [];
  for (const [table, title, , fields] of sections) {
    const id = "daily_" + table + (table === "delivery_history" ? "_v2" : "");
    const watch = table === "github_watch";
    const args = watch ? { filter: "attention" } : {};
    const properties = watch ? { filter: { type: "string", enum: ["all", "attention"] } } : {};
    functions.push({
      id, name: title, kind: "tool", tool_name: id, tool_description: "Format the daily " + title + " view.",
      input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
      timeout_ms: 5000, capabilities: [], bindings: [],
      source: 'export const access = {};\n' + format.toString() +
        '\nexport default function execute(context) { return format(context.table, "' + table + '", ' + JSON.stringify(fields) + ', context.input.filter); }\n',
    });
    bindings.push({ id: table, function: id, table, args });
    const cols = fields.map(field => {
      const label = field[0].toUpperCase() + field.slice(1).replaceAll("_", " ");
      return 'Col("' + label + '", ' + table + '.rows.' + field + ')';
    });
    program.push(table + ' = Query("' + id + '", ' + (watch ? '{filter: $filter}' : '{}') + ', {rows: [], count: 0, active: 0, alerts: 0, note: ""})');
    program.push(id + ' = Card([CardHeader("' + title + '", ' + table + '.note), ' +
      (watch ? 'Select("filter", [SelectItem("attention", "Needs attention"), SelectItem("all", "All repositories")], "Coverage", null, $filter), ' : '') +
      'Table([' + cols.join(", ") + '])])');
    cards.push(id);
  }
  return {
    functions,
    content: [
      'root = Stack([totals, ' + cards.join(", ") + '], "column", "l")',
      '$filter = "attention"',
      'totals = Stack([Stat("Watching", "" + github_watch.active, "neutral"), Stat("Alerts", "" + github_watch.alerts, "needs"), Stat("Milestones", "" + milestones.count, "running"), Stat("Drafts", "" + delivery_specs.count, "neutral")], "row", "m", "center")',
      ...program,
    ].join("\n"),
    manifest: { format: "openui-lang", library: { name: "stageflow", version: "1.0.0" }, bindings, actions,
      refresh: { on_view: true, auto_seconds: 60, ttl_seconds: 60 } },
  };
}

export async function onboard(call, repositories, everyHours = 1) {
  if (!Number.isSafeInteger(everyHours) || everyHours < 1) throw Error("Use positive whole hours.");
  const keys = new Set();
  for (const { repo, branch, check } of repositories) {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repo) || !branch || !check || keys.has(repo.toLowerCase())) {
      throw Error("Use distinct owner/name targets with a branch and a check.");
    }
    keys.add(repo.toLowerCase());
  }
  const table = "delivery_targets";
  const columns = { repo: "string", branch: "string", check: "string", visibility: "string", baseline: "string", checked_at: "string" };
  await call("write_table", { table, columns });
  const existing = new Map();
  let after;
  do {
    const page = await call("read_table", { table, after });
    for (const { key, values } of page.rows) existing.set(key, values);
    after = page.next_key;
  } while (after);
  for (let i = 0; i < repositories.length; i += 100) {
    const batch = repositories.slice(i, i + 100);
    await call("write_table", {
      table,
      rows: batch.map(({ repo, branch, check, private: hidden }) => {
        const key = repo.toLowerCase();
        const prior = existing.get(key);
        const changed = prior?.branch !== branch || prior?.check !== check;
        const set = { repo, branch, check, visibility: hidden ? "private" : "public" };
        return { key, set: changed ? { ...set, baseline: "", checked_at: "" } : set };
      }),
    });
    await call("write_table", {
      table: "github_watch", columns: watchColumns,
      rows: batch.map(({ repo }) => ({ key: repo.toLowerCase(), set: {}, on_insert: { ...defaults, enabled: true, every_hours: everyHours } })),
    });
  }
}

export async function daily(call, request, project, replace) {
  for (const [table, , fields] of sections) {
    const columns = typeof fields === "string" ? Object.fromEntries(fields.split(" ").map(f => [f, "string"])) : fields;
    await call("write_table", { table, columns });
  }
  return activateReport(call, request, project, { id: "daily", title: "Frosty · Daily review", ...dailyView() }, replace);
}

export async function activateReport(call, request, project, { id, title, functions, content, manifest }, replace = false) {
  const key = "agent:frosty/" + id;
  const existing = await call("get_artifact", { key }, "artifact.not_found");
  if (existing && !replace) {
    const program = await call("get_artifact", { key, view: "content", version: existing.version });
    const { format, library, bindings, actions, refresh } = existing.live ?? {};
    const actual = JSON.parse(JSON.stringify({ format, library, bindings, actions, refresh }));
    if (existing.title !== title || program.text !== content || program.truncated || !isDeepStrictEqual(actual, manifest)) {
      throw Error(id === "daily" ? "Review the local daily view before replacing it with --replace." : "Review the local " + id + " view.");
    }
  }
  const metadata = existing ? { description: existing.description, tags: existing.tags, summary: existing.summary } : {};
  const artifact = { owner: { kind: "agent", agent: "frosty" }, id, kind: "live.declarative", title, content, manifest, ...metadata };
  await request("artifacts/validate", { ...artifact, project_root: project });
  const current = await request("agents/frosty");
  const definition = parse(current.yaml);
  definition.tools ??= {};
  const attachments = definition.tools.functions ??= [];
  let changed = false;
  const installed = new Set((await request("functions")).functions.map(f => f.id));
  for (const fn of functions) {
    const attached = attachments.find(f => f.id === fn.id);
    const expected = { id: fn.id, chat: false, grants: [] };
    if (attached && !isDeepStrictEqual(attached, expected)) throw Error("Review local attachment " + fn.id);
    if (installed.has(fn.id)) {
      const local = await request("functions/" + fn.id);
      if (!isDeepStrictEqual(local.definition, fn)) throw Error("Review local function " + fn.id);
    } else {
      await request("functions", { definition: fn });
    }
    if (!attached) {
      attachments.push(expected);
      changed = true;
    }
  }
  if (changed) await request("agents/frosty/save", { definition, baseRevision: current.agent.revision });
  const saved = existing && !replace ? undefined : await call("save_artifact", artifact);
  const refreshed = await call("refresh_artifact", { key });
  if (refreshed.errors.length) throw Error(refreshed.errors[0].code);
  console.log(saved?.url ?? key);
}
