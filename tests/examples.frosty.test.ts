import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { scriptedFakeAgent } from "../src/agent/fakeAgent.js";
import { createHost, type StageflowHost } from "../src/host/index.js";
import { LOCAL_OWNER } from "../src/owner/ownerScope.js";
import { resetGlobalStageflowHomeForTests } from "../src/project/globalHome.js";
import { mcpCall } from "./helpers/mcpCall.js";

it("shares Frosty's evolved schema while keeping the two installations independent", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-share-frosty-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  const sample = path.join(dir, "sample");
  const bundle = path.join(dir, "bundle");
  let host: StageflowHost | undefined;
  const share = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, ["examples/frosty/share.mjs", ...args], {
      env: { ...process.env, STAGEFLOW_URL: host!.url },
    });
    return stdout;
  };
  const agent = async (project: string) => {
    const response = await fetch(host!.url + "/api/agents/frosty?project_root=" + encodeURIComponent(project));
    expect(response.ok).toBe(true);
    return response.json();
  };
  const table = async (project_root: string, tool: string, args: Record<string, unknown> = {}) => {
    const result = await mcpCall(host!.url, tool, { project_root, table: "findings", ...args });
    expect(result.isError, JSON.stringify(result.raw)).toBe(false);
    return result.payload;
  };
  try {
    vi.stubEnv("STAGEFLOW_HOME", path.join(dir, "home"));
    vi.stubEnv("STAGEFLOW_MCP_STATELESS", "1");
    resetGlobalStageflowHomeForTests();
    await Promise.all([mkdir(source), mkdir(target)]);
    host = await createHost({ cwd: source, rootDir: source, listen: { port: 0 }, agent: scriptedFakeAgent([]) });
    await host.store.ensureProject(LOCAL_OWNER, target);
    await share("sample", sample);
    await share("install", sample, source, "local/source");
    const enable = await mcpCall(host.url, "set_agent_enabled", { id: "frosty", enabled: true });
    expect(enable.isError).toBe(false);
    expect(await agent(source)).toMatchObject({
      agent: { enabled: true, webChatUrl: null }, definition: { web_chat: { enabled: false } },
    });
    await table(source, "write_table", {
      columns: { reason: "string" },
      rows: [{ key: "private-row-alpha", set: { status: "deferred", reason: "private decision" } }],
    });
    const original = await table(source, "read_table");
    const schema = await table(source, "read_table", { limit: 0 });
    expect(schema.rows).toEqual([]);
    expect(schema.columns).toEqual(original.columns);
    expect(schema).not.toHaveProperty("next_key");
    await share("export", bundle, source);
    const files = (await readdir(bundle)).sort();
    expect(files).toEqual(["SHA256SUMS", "findings.json", "frosty.agent.yaml"]);
    for (const file of files) {
      const raw = await readFile(path.join(bundle, file), "utf8");
      expect(raw).not.toMatch(/private decision|private-row-alpha|local\/source/);
    }
    const preview = JSON.parse(await share("inspect", bundle));
    expect(preview).not.toHaveProperty("ignoredAgentFields");
    expect(preview.columns).toEqual(original.columns);
    expect(preview.definition).toEqual({
      id: "frosty", name: "Frosty", instructions: expect.stringContaining("rediscovery"),
      web_chat: { enabled: false },
      tools: { stageflow: { groups: ["tables", "artifacts.write"] } },
    });

    const yaml = path.join(bundle, "frosty.agent.yaml");
    const supplied = parse(await readFile(yaml, "utf8"));
    supplied.web_chat = { enabled: true };
    supplied.tools.builtin = ["shell"];
    supplied.enabled = true;
    const changed = stringify(supplied);
    await writeFile(yaml, changed);
    const sums = path.join(bundle, "SHA256SUMS");
    const digest = createHash("sha256").update(changed).digest("hex");
    await writeFile(sums, (await readFile(sums, "utf8")).replace(/^[a-f0-9]{64}/, digest));
    const edited = JSON.parse(await share("inspect", bundle));
    expect(edited.ignoredAgentFields.sort()).toEqual(["enabled", "tools", "web_chat"]);
    expect(edited.definition).toEqual(preview.definition);

    await share("install", bundle, target, "local/target");
    const detail = await agent(target);
    expect(detail.agent).toMatchObject({ enabled: false, webChatUrl: null });
    expect(detail.definition.web_chat.enabled).toBe(false);
    expect(detail.definition.tools.builtin).toEqual([]);
    expect(detail.definition.model.id).toBe("local/target");
    expect(await table(target, "read_table")).toMatchObject({ columns: original.columns, rows: [] });
    await table(target, "write_table", { rows: [{ key: "private-row-alpha", set: { status: "open" } }] });
    await expect(share("install", bundle, target)).rejects.toThrow("already has a findings table");
    expect((await table(source, "read_table")).rows).toEqual(original.rows);
    await appendFile(path.join(bundle, "findings.json"), " ");
    await expect(share("inspect", bundle)).rejects.toThrow("SHA256SUMS");
  } finally {
    await host?.close();
    vi.unstubAllEnvs();
    resetGlobalStageflowHomeForTests();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
