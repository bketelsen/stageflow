import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { parse, stringify } from "yaml";

const [action, folder, root, model] = process.argv.slice(2);
const project = action === "overview" ? folder : root;
const base = process.env.STAGEFLOW_URL || "http://127.0.0.1:3847";
const token = process.env.STAGEFLOW_CONTROL_TOKEN;
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const files = ["frosty.agent.yaml", "findings.json"];

function frosty({ name, instructions }) {
  return {
    id: "frosty", name, instructions,
    web_chat: { enabled: false },
    tools: { stageflow: { groups: ["tables", "artifacts.write"] } },
  };
}

function inventory(contents) {
  return contents.map((text, i) => createHash("sha256").update(text).digest("hex") + "  " + files[i] + "\n").join("");
}

async function pack(definition, columns) {
  const contents = [stringify(frosty(definition)), JSON.stringify(columns, null, 2) + "\n"];
  await mkdir(folder);
  for (const [i, file] of files.entries()) await writeFile(path.join(folder, file), contents[i]);
  await writeFile(path.join(folder, "SHA256SUMS"), inventory(contents));
}

async function unpack() {
  const contents = await Promise.all(files.map((file) => readFile(path.join(folder, file), "utf8")));
  if (inventory(contents) !== await readFile(path.join(folder, "SHA256SUMS"), "utf8")) {
    throw new Error("Package contents differ from SHA256SUMS.");
  }
  const supplied = parse(contents[0]);
  const definition = frosty(supplied);
  const ignored = Object.keys(supplied).filter((field) => !isDeepStrictEqual(supplied[field], definition[field]));
  return {
    definition, columns: JSON.parse(contents[1]),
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

async function overview(call) {
  const current = await request("agents/frosty");
  const fn = parse(await readFile(new URL("frosty_overview.function.yaml", import.meta.url), "utf8"));
  const content = await readFile(new URL("overview.oui", import.meta.url), "utf8");
  const attached = current.definition.tools.functions ?? [];
  if (!attached.some(({ id }) => id === fn.id)) {
    const { functions } = await request("functions");
    if (!functions.some(({ id }) => id === fn.id)) {
      await request("functions", { definition: fn });
    } else {
      const existing = await request("functions/" + fn.id);
      const expected = { ...fn, capabilities: [], bindings: [] };
      if (!isDeepStrictEqual(existing.definition, expected)) {
        throw new Error("Review the existing frosty_overview function before attaching it.");
      }
    }
    const definition = parse(current.yaml);
    definition.tools ??= {};
    definition.tools.functions = [...attached, { id: fn.id }];
    await request("agents/frosty/save", { definition, baseRevision: current.agent.revision });
  }
  const saved = await call("save_artifact", {
    owner: { kind: "agent", agent: "frosty" }, id: "overview", kind: "live.declarative",
    title: "Findings overview", content,
    manifest: {
      format: "openui-lang", library: { name: "stageflow", version: "1.0.0" },
      bindings: [{ id: "findings", function: fn.id, table: "findings", args: { status: "all" } }],
      refresh: { on_view: true, ttl_seconds: 30 },
    },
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
    throw new Error("Use sample DIR, inspect DIR, export DIR PROJECT, install DIR PROJECT [MODEL] or overview PROJECT.");
  }

  const client = new Client({ name: "share-frosty", version: "1" });
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { project_root: path.resolve(project), ...args } });
    const data = JSON.parse(result.content[0].text);
    if (result.isError) throw new Error(data.message ?? data.code);
    return data;
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp?toolsets=tables,artifacts", base), {
      requestInit: { headers },
    }));
    if (action === "overview") return await overview(call);
    if (action === "export") {
      const { definition } = await request("agents/frosty");
      const { columns } = await call("read_table", { table: "findings", limit: 0 });
      return await pack(definition, columns);
    }

    const { definition, columns, ignoredAgentFields } = await unpack();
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
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
