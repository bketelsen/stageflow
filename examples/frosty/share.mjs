import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { parse, stringify } from "yaml";

const [action, first, second, option] = process.argv.slice(2);
const [folder, project] = action === "overview" ? [second, first] : [first, second];
const base = process.env.STAGEFLOW_URL || "http://127.0.0.1:3847";
const token = process.env.STAGEFLOW_CONTROL_TOKEN;
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const files = ["frosty.agent.yaml", "findings.json"];
const filesWithOverview = [...files, "overview.yaml", "frosty_overview.function.yaml"];

function frosty({ name, instructions }) {
  return {
    id: "frosty", name, instructions,
    web_chat: { enabled: false },
    tools: { stageflow: { groups: ["tables", "artifacts.write"] } },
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
  return {
    definition, columns: JSON.parse(contents[1]),
    ...(hasOverview ? { overview: portableOverview(parse(contents[2]), parse(contents[3])) } : {}),
    ...(ignored.length ? { ignoredAgentFields: ignored } : {}),
  };
}

async function request(route, body) {
  const url = new URL("/api/" + route, base);
  url.searchParams.set("project_root", path.resolve(project));
  const response = await fetch(url, {
    headers: { ...headers, "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? result.code ?? response.statusText);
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

async function overview(call) {
  const { fn, view } = await loadOverview();
  const current = await request("agents/frosty");
  const attached = current.definition.tools.functions ?? [];
  const needsAttachment = !attached.some(({ id }) => id === fn.id);
  if (needsAttachment || folder !== undefined) {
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
  if (needsAttachment) {
    const definition = parse(current.yaml);
    definition.tools ??= {};
    definition.tools.functions = [...attached, { id: fn.id }];
    await request("agents/frosty/save", { definition, baseRevision: current.agent.revision });
  }
  const saved = await call("save_artifact", {
    owner: { kind: "agent", agent: "frosty" }, id: "overview", kind: "live.declarative",
    ...view,
  });
  const refreshed = await call("refresh_artifact", { key: saved.key });
  if (refreshed.errors.length) throw new Error(refreshed.errors[0].code);
  console.log(saved.url);
}

async function main() {
  if (action === "sample" && folder) {
    const fixture = new URL("../../tests/fixtures/agents/frosty.agent.yaml", import.meta.url);
    return pack(parse(await readFile(fixture, "utf8")), { evidence: "string", status: "string" });
  }
  if (action === "inspect" && folder) {
    console.log(JSON.stringify(await unpack(), null, 2));
    return;
  }
  if (!project || !["export", "install", "overview"].includes(action)) {
    throw new Error("Use sample DIR, inspect DIR, export DIR PROJECT [--with-overview], install DIR PROJECT [MODEL] or overview PROJECT [DIR].");
  }

  const client = new Client({ name: "share-frosty", version: "1" });
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { project_root: path.resolve(project), ...args } });
    const data = JSON.parse(result.content[0].text);
    if (result.isError) throw new Error(data.message ?? data.error ?? data.code);
    return data;
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables,artifacts", base), {
      requestInit: { headers },
    }));
    if (action === "overview") return await overview(call);
    if (action === "export") {
      if (option && option !== "--with-overview") throw new Error("Use export DIR PROJECT [--with-overview].");
      const { definition } = await request("agents/frosty");
      const { columns } = await call("read_table", { table: "findings", limit: 0 });
      return await pack(definition, columns, option ? await exportOverview(call) : undefined);
    }

    const { definition, columns, ignoredAgentFields, overview: bundled } = await unpack();
    if (ignoredAgentFields) console.warn("Ignoring agent fields:", JSON.stringify(ignoredAgentFields));
    let after;
    do {
      const page = await call("read_table", { after });
      if (page.tables.includes("findings")) throw new Error("This project already has a findings table.");
      after = page.next_key;
    } while (after);
    if (option) definition.model = { id: option };
    await request("agents", { definition });
    await call("write_table", { table: "findings", columns });
    console.log("Created an empty findings table. Frosty and public web chat are disabled. Review the agent before enabling it.");
    if (bundled) console.log("Overview inactive. Review the function and program, then run overview PROJECT DIR.");
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
