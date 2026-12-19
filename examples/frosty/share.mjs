import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { parse, stringify } from "yaml";
import { daily, onboard } from "./daily.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "with-overview": { type: "boolean" }, replace: { type: "boolean" } },
});
const [action, first, second, model] = positionals;
const [folder, project] = ["overview", "readers", "daily", "orchestrate"].includes(action) ? [second, first] : [first, second];
const base = process.env.STAGEFLOW_URL || "http://127.0.0.1:3847";
const token = process.env.STAGEFLOW_CONTROL_TOKEN;
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const files = ["frosty.agent.yaml", "findings.json"];
const filesWithOverview = [...files, "overview.yaml", "frosty_overview.function.yaml"];

function frosty({ name, instructions }) {
  return {
    id: "frosty", name, instructions,
    web_chat: { enabled: false },
    tools: { stageflow: { groups: ["tables", "artifacts.write"], tools: ["get_artifact"] } },
  };
}

function inventory(names, contents) {
  return contents.map((text, i) => createHash("sha256").update(text).digest("hex") + "  " + names[i] + "\n").join("");
}

async function pack(definition, columns, overview) {
  const names = overview ? filesWithOverview : files;
  const contents = [stringify(frosty(definition)), JSON.stringify(columns, null, 2) + "\n"];
  if (overview) contents.push(stringify(overview.view, { lineWidth: 0 }), stringify(overview.fn, { lineWidth: 0 }));
  await mkdir(folder);
  for (const [i, file] of names.entries()) await writeFile(path.join(folder, file), contents[i]);
  await writeFile(path.join(folder, "SHA256SUMS"), inventory(names, contents));
}

async function unpack() {
  const sums = await readFile(path.join(folder, "SHA256SUMS"), "utf8");
  const hasOverview = sums.includes("  overview.yaml\n");
  const names = hasOverview ? filesWithOverview : files;
  const contents = await Promise.all(names.map((file) => readFile(path.join(folder, file), "utf8")));
  if (inventory(names, contents) !== sums) {
    throw new Error("Package contents differ from SHA256SUMS.");
  }
  const supplied = parse(contents[0]);
  const definition = frosty(supplied);
  const ignored = Object.keys(supplied).filter((field) => !isDeepStrictEqual(supplied[field], definition[field]));
  const overview = hasOverview ? portableOverview(parse(contents[2]), parse(contents[3])) : undefined;
  if (overview) {
    overview.fn.timeout_ms = Math.min(overview.fn.timeout_ms ?? 5000, 5000);
  }
  return {
    definition, columns: JSON.parse(contents[1]),
    ...(overview ? { overview: { ...overview, chat: false } } : {}),
    ...(ignored.length ? { ignoredAgentFields: ignored } : {}),
  };
}

async function request(route, body, method = "POST") {
  const url = new URL("/api/" + route, base);
  url.searchParams.set("project_root", path.resolve(project));
  const response = await fetch(url, {
    headers: { ...headers, "Content-Type": "application/json" },
    ...(body ? { method, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? result.error ?? result.code ?? response.statusText);
  return result;
}

function portableOverview({ title, content, manifest }, fn) {
  const { format, library, bindings, refresh, actions } = manifest;
  if (!Array.isArray(bindings) || bindings.length !== 1 || bindings[0]?.table !== "findings" ||
      bindings[0].function !== "frosty_overview" || actions?.length) {
    throw new Error("Share a read-only overview with one frosty_overview binding to findings.");
  }
  if (fn.id !== "frosty_overview" || fn.kind !== "tool" || fn.capabilities?.length || fn.bindings?.length) {
    throw new Error("The shared frosty_overview tool must require no additional access.");
  }
  // Explicit empty lists let the Host check the JavaScript access declaration on create.
  return {
    view: { title, content, manifest: { format, library, bindings, refresh } },
    fn: { ...fn, capabilities: [], bindings: [] },
  };
}

async function exportOverview(call) {
  const key = "agent:frosty/overview";
  const record = await call("get_artifact", { key });
  if (record.kind !== "live.declarative" || record.scope !== "project") {
    throw new Error("Expected a project live.declarative overview.");
  }
  const program = await call("get_artifact", { key, view: "content", version: record.version });
  if (program.truncated) throw new Error("The overview program is incomplete.");
  const { definition } = await request("functions/frosty_overview");
  return portableOverview({ title: record.title, content: program.text, manifest: record.live }, definition);
}

async function loadOverview() {
  if (folder !== undefined) {
    const { overview } = await unpack();
    if (!overview) throw new Error("This folder has no overview. Export with --with-overview.");
    return overview;
  }
  return {
    fn: parse(await readFile(new URL("frosty_overview.function.yaml", import.meta.url), "utf8")),
    view: {
      title: "Findings overview", content: await readFile(new URL("overview.oui", import.meta.url), "utf8"),
      manifest: {
        format: "openui-lang", library: { name: "stageflow", version: "1.0.0" },
        bindings: [{ id: "findings", function: "frosty_overview", table: "findings", args: { status: "all" } }],
        refresh: { on_view: true, ttl_seconds: 30 },
      },
    },
  };
}

async function checkOverview(call, view) {
  if (values.replace) return;
  const key = "agent:frosty/overview";
  const record = await call("get_artifact", { key }, "artifact.not_found");
  if (!record) return;
  const live = record.live;
  if (record.kind === "live.declarative" && record.title === view.title && !live.actions?.length) {
    const { format, library, bindings, refresh } = live;
    const program = await call("get_artifact", { key, view: "content", version: record.version });
    if (!program.truncated && program.text === view.content &&
        isDeepStrictEqual({ format, library, bindings, refresh }, view.manifest)) return;
  }
  throw new Error("The local overview differs. Review it and use --replace to publish over it.");
}

async function overview(call) {
  const { fn, view } = await loadOverview();
  const current = await request("agents/frosty");
  await checkOverview(call, view);
  const artifact = { owner: { kind: "agent", agent: "frosty" }, id: "overview", kind: "live.declarative", ...view };
  await request("artifacts/validate", { ...artifact, project_root: path.resolve(project) });
  const attached = current.definition.tools.functions ?? [];
  const previous = attached.find(({ id }) => id === fn.id);
  if (!previous || folder !== undefined) {
    const { functions } = await request("functions");
    if (!functions.some(({ id }) => id === fn.id)) {
      await request("functions", { definition: fn });
    } else {
      const existing = await request("functions/" + fn.id);
      if (!isDeepStrictEqual(existing.definition, { ...fn, capabilities: [], bindings: [] })) {
        throw new Error("Review the existing frosty_overview function. It differs from this overview.");
      }
    }
  }
  if (!previous || previous.chat !== false) {
    const definition = parse(current.yaml);
    definition.tools ??= {};
    definition.tools.functions = previous
      ? attached.map((entry) => entry.id === fn.id ? { ...entry, chat: false } : entry)
      : [...attached, { id: fn.id, chat: false }];
    await request("agents/frosty/save", { definition, baseRevision: current.agent.revision });
  }
  const saved = await call("save_artifact", artifact);
  const refreshed = await call("refresh_artifact", { key: saved.key });
  if (refreshed.errors.length) throw new Error(refreshed.errors[0].code);
  console.log(saved.url);
}

async function readers() {
  const current = await request("agents/frosty");
  const fixture = async (file) => parse(await readFile(new URL(file, import.meta.url), "utf8"));
  const reader = await fixture("read_issue.function.yaml");
  const research = await fixture("frosty_research.agent.yaml");
  const { functions } = await request("functions");
  const { agents } = await request("agents");
  const definition = parse(current.yaml);
  const attachment = {
    id: reader.id, grants: [{ id: "file_workspace_sf_private_issues_cleared", root: "workspace", path: ".sf-private/issues/cleared" }],
  };
  const previous = definition.tools?.functions?.find(f => f.id === reader.id);
  const legacy = value => JSON.parse(JSON.stringify(value).replaceAll(".sf-private/issues/", ".frosty-issues/")
    .replaceAll("file_workspace_sf_private_issues_", "file_workspace_frosty_issues_"));
  const upgrade = isDeepStrictEqual(previous, legacy(attachment));
  if (previous && !upgrade && !isDeepStrictEqual(previous, attachment)) throw new Error("Review the local read_issue attachment.");
  let researchUpdate;
  const installed = agents.some(a => a.id === research.id);
  if (installed) {
    const existing = await request("agents/" + research.id);
    const { model, enabled, web_chat, ...local } = parse(existing.yaml);
    const { web_chat: off, ...expected } = research;
    if (isDeepStrictEqual(local.tools, legacy(expected.tools))) {
      local.tools = expected.tools;
      researchUpdate = { definition: { ...parse(existing.yaml), tools: expected.tools }, baseRevision: existing.agent.revision };
    }
    if (existing.definition.web_chat.enabled || !isDeepStrictEqual(local, expected)) {
      throw new Error("Review the local Frosty Research definition.");
    }
  }
  // Only migrate the two unmodified readers from the original single-owner cache.
  const oldSource = {
    read_issue: "6cee911a0a2da16627674e2562beaa81ca63847c524b7ec42d637dc664973c9a",
    research_issue: "a7b5b45913421c928a4d8f67c900da6775278e348014fb50b9f99269115db51c",
  };
  const saves = [];
  for (const fn of [reader, {
    ...reader, id: "research_issue", tool_name: "research_issue", name: "Research a watched GitHub issue",
    source: reader.source.replaceAll(".sf-private/issues/cleared", ".sf-private/issues/research"),
  }]) {
    if (functions.some(f => f.id === fn.id)) {
      const existing = await request("functions/" + fn.id);
      const { capabilities, bindings, ...local } = existing.definition;
      const expected = { timeout_ms: 5000, ...fn };
      if (isDeepStrictEqual(local, expected)) continue;
      if (createHash("sha256").update(local.source).digest("hex") !== oldSource[fn.id] ||
          !isDeepStrictEqual(local, { ...expected, source: local.source })) throw new Error("Review the local " + fn.id + " function.");
      saves.push(() => request("functions/" + fn.id, { definition: fn, baseRevision: existing.revision }, "PUT"));
    } else {
      saves.push(() => request("functions", { definition: fn }));
    }
  }
  for (const save of saves) await save();
  const probe = await request("functions/read_issue/test", {
    real: true, input: { input: { key: "frostyard/probe:0", ref: "probe", snapshot: "probe" } },
  });
  if (!probe.ok && probe.code !== "not_found") throw new Error("Issue cache inaccessible (" + probe.code + "). Use a project outside Stageflow home and check Host file access.");
  if (!installed) await request("agents", { definition: { ...research, model: definition.model } });
  if (researchUpdate) await request("agents/" + research.id + "/save", researchUpdate);
  if (!previous || upgrade) {
    definition.tools ??= {};
    definition.tools.functions ??= [];
    if (upgrade) Object.assign(previous, attachment);
    else definition.tools.functions.push(attachment);
    await request("agents/frosty/save", { definition, baseRevision: current.agent.revision });
  }
  console.log("Attached read_issue to Frosty. Review and enable Frosty Research separately.");
}

async function orchestrate(partnerModel) {
  const frosty = await request("agents/frosty");
  const { agents } = await request("agents");
  const partner = agents.some(a => a.id === "frosty_partner") ? await request("agents/frosty_partner") : undefined;
  if (frosty.definition.web_chat.enabled || partner?.definition.web_chat.enabled) {
    throw new Error("Disable web chat before granting file, shell and pipeline access.");
  }
  if (!partner && !partnerModel) throw new Error("Supply PARTNER_MODEL to create Frosty Partner.");
  const fixture = parse(await readFile(new URL("frosty_partner.agent.yaml", import.meta.url), "utf8"));
  const union = (previous = [], extra) => [...new Set([...previous, ...extra])];
  async function grant(current, definition) {
    const tools = definition.tools ??= {};
    tools.builtin = union(tools.builtin, ["read", "write", "shell"]);
    const sf = tools.stageflow ??= {};
    sf.groups = union(sf.groups, ["discover", "pipelines.author", "runs.read", "runs.control",
      "runs.cleanup", "gates.read", "triggers", "functions.read", "functions.write", "functions.test"]);
    if (!current) {
      await request("agents", { definition });
      await request("agents/frosty_partner/enable", {});
    } else if (!isDeepStrictEqual(parse(current.yaml), definition)) {
      await request("agents/" + definition.id + "/save", { definition, baseRevision: current.agent.revision });
    }
  }
  const assistant = partner ? parse(partner.yaml) : { ...fixture, model: { id: partnerModel } };
  assistant.instructions = assistant.instructions.replace(
    /Leave submission of jobs to Frosty and\s+decisions about approval and merging to the operator\./,
    "Manage pipelines as assigned. Route repository deliveries through Frosty's approval worker. Leave approvals and merges to the operator.",
  );
  await grant(partner, assistant);
  const lead = parse(frosty.yaml);
  lead.sub_agents = union(lead.sub_agents, ["frosty_partner"]);
  await grant(frosty, lead);
  console.log("Granted pipeline tools and local file and shell access. Always on console chats update next turn. Otherwise start a new session.");
}

async function main() {
  const counts = { orchestrate: [2, 3], daily: [2], onboard: [3], readers: [2], sample: [2], inspect: [2], export: [3], install: [3, 4], overview: [2, 3], activate: [3] };
  if (!Object.hasOwn(counts, action) || !counts[action].includes(positionals.length) ||
      positionals.some((value) => !value.trim()) || (values["with-overview"] && action !== "export") ||
      (values.replace && action !== "activate" && action !== "overview" && action !== "daily")) {
    throw new Error("Use sample DIR, orchestrate PROJECT [PARTNER_MODEL], readers PROJECT, daily PROJECT [--replace], onboard FILE PROJECT, inspect DIR, export DIR PROJECT [--with-overview], install DIR PROJECT [MODEL], activate DIR PROJECT [--replace] or overview PROJECT [--replace].");
  }
  if (action === "orchestrate") return orchestrate(second);
  if (action === "readers") return readers();
  if (action === "sample") {
    const fixture = new URL("../../tests/fixtures/agents/frosty.agent.yaml", import.meta.url);
    return pack(parse(await readFile(fixture, "utf8")), { evidence: "string", status: "string" });
  }
  if (action === "inspect") {
    console.log(JSON.stringify(await unpack(), null, 2));
    return;
  }

  const client = new Client({ name: "share-frosty", version: "1" });
  async function call(name, args, missingCode) {
    const result = await client.callTool({ name, arguments: { project_root: path.resolve(project), ...args } });
    const data = JSON.parse(result.content[0].text);
    if (result.isError && missingCode && data.code === missingCode) return undefined;
    if (result.isError) throw new Error(data.message ?? data.error ?? data.code);
    return data;
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables,artifacts", base), {
      requestInit: { headers },
    }));
    if (action === "daily") return await daily(call, request, path.resolve(project), values.replace);
    if (action === "onboard") return await onboard(call, JSON.parse(await readFile(folder, "utf8")));
    if (action === "overview" || action === "activate") return await overview(call);
    if (action === "export") {
      const { definition } = await request("agents/frosty");
      const { columns } = await call("read_table", { table: "findings", limit: 0 });
      return await pack(definition, columns, values["with-overview"] ? await exportOverview(call) : undefined);
    }

    const { definition, columns, ignoredAgentFields, overview: bundled } = await unpack();
    if (ignoredAgentFields) console.warn("Ignoring agent fields:", JSON.stringify(ignoredAgentFields));
    let after;
    do {
      const page = await call("read_table", { after });
      if (page.tables.includes("findings")) throw new Error("This project already has a findings table.");
      after = page.next_key;
    } while (after);
    if (model) definition.model = { id: model };
    await request("agents", { definition });
    await call("write_table", { table: "findings", columns });
    console.log("Created an empty findings table. Frosty and public web chat are disabled. Review the agent before enabling it.");
    if (bundled) console.log("Overview inactive. Review the function and program, then run activate DIR PROJECT.");
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
